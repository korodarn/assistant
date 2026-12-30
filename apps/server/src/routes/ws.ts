import {
  buildLLMMessages,
  parseAvatarConfig,
  type ClientWsEvent,
  type MicMode,
  type PipelineStatus,
  type ServerWsEvent,
} from '@assistant/shared';
import type { Server, ServerWebSocket } from 'bun';
import type { AppDatabase } from '../db/client.ts';
import {
  createMessage,
  getConversationById,
  getRoleById,
  listMessagesByConversation,
  updateConversation,
} from '../db/repositories.ts';
import {
  DISABLED_VAD_GATE,
  analyzePcmS16le,
  evaluateUtteranceGate,
  formatUtteranceMetrics,
  type VadGateConfig,
} from '../pipeline/audio-metrics.ts';
import { AvatarCueParser } from '../pipeline/avatar-cue-parser.ts';
import { SentenceBuffer } from '../pipeline/sentence-buffer.ts';
import { InferenceProviderError, type InferenceProvider } from '../providers/inference.ts';
import { LLMProviderError, type LLMProvider } from '../providers/llm.ts';

export interface WsConnectionData {
  conversationId: string;
}

export interface WsDependencies {
  db: AppDatabase;
  llmProvider: LLMProvider;
  inferenceProvider: InferenceProvider;
  vadGate?: VadGateConfig;
}

interface SessionState {
  ws: ServerWebSocket<WsConnectionData>;
  conversationId: string;
  micActive: boolean;
  micMode: MicMode;
  sampleRate: number;
  ttsEnabled: boolean;
  status: PipelineStatus;
  pendingVadChunks: Uint8Array[];
  pendingVadBytes: number;
  preRollChunks: Uint8Array[];
  preRollBytes: number;
  speechActive: boolean;
  utteranceChunks: Uint8Array[];
  utteranceBytes: number;
  speechOnlyChunks: Uint8Array[];
  speechWindowCount: number;
  speechDurationMs: number;
  vadProbSum: number;
  vadProbMax: number;
  silenceMs: number;
  vadChain: Promise<void>;
  sttAbortController: AbortController | null;
  activeTurn: {
    abortController: AbortController;
    messageId: string;
  } | null;
}

const VAD_WINDOW_MS = 250;
const PRE_ROLL_MS = 300;
const SILENCE_HANGOVER_MS = 750;
const MIN_UTTERANCE_MS = 200;

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function summarizeTitle(content: string): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 48) return singleLine;
  return `${singleLine.slice(0, 45).trimEnd()}...`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function createWsHandlers(deps: WsDependencies) {
  const sessions = new WeakMap<ServerWebSocket<WsConnectionData>, SessionState>();
  const vadGate: VadGateConfig = deps.vadGate ?? DISABLED_VAD_GATE;

  function sendEvent(ws: ServerWebSocket<WsConnectionData>, event: ServerWsEvent): void {
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // Socket may already be closed.
    }
  }

  function setStatus(session: SessionState, status: PipelineStatus): void {
    if (session.status === status) return;
    session.status = status;
    sendEvent(session.ws, { type: 'pipeline.status', status });
  }

  function resetAudioBuffers(session: SessionState): void {
    session.pendingVadChunks = [];
    session.pendingVadBytes = 0;
    session.preRollChunks = [];
    session.preRollBytes = 0;
    session.speechActive = false;
    session.utteranceChunks = [];
    session.utteranceBytes = 0;
    session.speechOnlyChunks = [];
    session.speechWindowCount = 0;
    session.speechDurationMs = 0;
    session.vadProbSum = 0;
    session.vadProbMax = 0;
    session.silenceMs = 0;
  }

  function cancelActiveTurn(session: SessionState, reason: 'barge_in' | 'user_stop'): void {
    let cancelled = false;
    if (session.sttAbortController) {
      session.sttAbortController.abort();
      session.sttAbortController = null;
      cancelled = true;
    }
    if (session.activeTurn) {
      session.activeTurn.abortController.abort();
      session.activeTurn = null;
      cancelled = true;
    }
    if (cancelled) {
      sendEvent(session.ws, { type: 'pipeline.cancelled', reason });
    }
    setStatus(session, session.micActive ? 'listening' : 'idle');
  }

  function appendPreRoll(session: SessionState, chunk: Uint8Array): void {
    const maxPreRollBytes = Math.floor((session.sampleRate * 2 * PRE_ROLL_MS) / 1000);
    session.preRollChunks.push(chunk);
    session.preRollBytes += chunk.byteLength;
    while (session.preRollBytes > maxPreRollBytes && session.preRollChunks.length > 1) {
      const removed = session.preRollChunks.shift()!;
      session.preRollBytes -= removed.byteLength;
    }
  }

  function persistUserTurn(
    session: SessionState,
    content: string,
  ): { messageId: string; text: string } | null {
    const conversation = getConversationById(deps.db, session.conversationId);
    if (!conversation) {
      sendEvent(session.ws, {
        type: 'error',
        code: 'CONVERSATION_NOT_FOUND',
        message: `Conversation "${session.conversationId}" not found`,
        stage: 'ws',
      });
      return null;
    }

    const role = getRoleById(deps.db, conversation.roleId);
    const isFirstMessage = listMessagesByConversation(deps.db, session.conversationId).length === 0;
    const created = createMessage(deps.db, session.conversationId, {
      sender: 'user',
      content,
    });

    if (
      role &&
      isFirstMessage &&
      (conversation.title === 'New Conversation' || conversation.title === `${role.name} Chat`)
    ) {
      updateConversation(deps.db, session.conversationId, {
        title: summarizeTitle(created.content),
      });
    }

    return { messageId: created.id, text: created.content };
  }

  async function runAssistantTurn(session: SessionState, ttsEnabled: boolean): Promise<void> {
    const conversation = getConversationById(deps.db, session.conversationId);
    if (!conversation) {
      sendEvent(session.ws, {
        type: 'error',
        code: 'CONVERSATION_NOT_FOUND',
        message: `Conversation "${session.conversationId}" not found`,
        stage: 'llm',
      });
      setStatus(session, session.micActive ? 'listening' : 'idle');
      return;
    }

    const role = getRoleById(deps.db, conversation.roleId);
    if (!role) {
      sendEvent(session.ws, {
        type: 'error',
        code: 'ROLE_NOT_FOUND',
        message: `Role "${conversation.roleId}" not found`,
        stage: 'llm',
      });
      setStatus(session, session.micActive ? 'listening' : 'idle');
      return;
    }

    const abortController = new AbortController();
    const messageId = crypto.randomUUID();
    const turn = { abortController, messageId };
    session.activeTurn = turn;
    setStatus(session, 'thinking');

    const history = listMessagesByConversation(deps.db, session.conversationId);
    const avatarConfig = parseAvatarConfig(role.avatarConfigJson);
    const parseAvatarCues = Boolean(
      avatarConfig?.enabled && avatarConfig.enableExpressions !== false,
    );
    const llmMessages = buildLLMMessages(role, history);
    const cueParser = parseAvatarCues ? new AvatarCueParser() : null;
    const sentenceBuffer = new SentenceBuffer();

    let fullText = '';
    let ttsSeq = 0;
    let ttsChain: Promise<void> = Promise.resolve();
    let persisted = false;

    const emitCleanChunk = (cleanText: string) => {
      if (!cleanText) return;
      fullText += cleanText;
      sendEvent(session.ws, { type: 'llm.token', messageId, token: cleanText });
      for (const sentence of sentenceBuffer.push(cleanText)) {
        enqueueTts(sentence);
      }
    };

    const enqueueTts = (sentence: string) => {
      if (!ttsEnabled || !session.ttsEnabled || !sentence.trim()) return;
      ttsChain = ttsChain.then(async () => {
        if (abortController.signal.aborted || session.activeTurn !== turn || !session.ttsEnabled) {
          return;
        }
        setStatus(session, 'speaking');
        try {
          const result = await deps.inferenceProvider.synthesize(sentence, {
            voiceId: role.voiceId,
            format: 'wav',
            signal: abortController.signal,
          });
          if (abortController.signal.aborted || session.activeTurn !== turn) return;
          const dataBase64 = Buffer.from(result.audio).toString('base64');
          sendEvent(session.ws, {
            type: 'tts.audio',
            messageId,
            seq: ttsSeq++,
            mimeType: result.mimeType,
            sampleRate: result.sampleRate,
            dataBase64,
          });
        } catch (err) {
          if (isAbortError(err) || abortController.signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          const code = err instanceof InferenceProviderError ? err.code : 'TTS_ERROR';
          console.error(`[ws][tts] Synthesis failed:`, msg);
          sendEvent(session.ws, {
            type: 'error',
            code,
            message: msg,
            stage: 'tts',
          });
        }
      });
    };

    try {
      for await (const token of deps.llmProvider.streamChat({
        messages: llmMessages,
        signal: abortController.signal,
      })) {
        if (abortController.signal.aborted || session.activeTurn !== turn) {
          break;
        }
        if (cueParser) {
          const parsed = cueParser.push(token);
          for (const cue of parsed.cues) {
            sendEvent(session.ws, { type: 'avatar.cue', messageId, ...cue });
          }
          emitCleanChunk(parsed.text);
        } else {
          emitCleanChunk(token);
        }
      }

      if (cueParser && !abortController.signal.aborted && session.activeTurn === turn) {
        const flushed = cueParser.flush();
        for (const cue of flushed.cues) {
          sendEvent(session.ws, { type: 'avatar.cue', messageId, ...cue });
        }
        emitCleanChunk(flushed.text);
      }

      if (abortController.signal.aborted || session.activeTurn !== turn) {
        if (fullText.trim().length > 0 && !persisted) {
          persisted = true;
          try {
            createMessage(deps.db, session.conversationId, {
              id: messageId,
              sender: 'assistant',
              content: fullText,
            });
            sendEvent(session.ws, { type: 'llm.done', messageId, content: fullText });
          } catch {
            // Conversation may have been deleted.
          }
        }
        return;
      }

      persisted = true;
      createMessage(deps.db, session.conversationId, {
        id: messageId,
        sender: 'assistant',
        content: fullText,
      });
      sendEvent(session.ws, { type: 'llm.done', messageId, content: fullText });

      for (const sentence of sentenceBuffer.flush()) {
        enqueueTts(sentence);
      }

      await ttsChain;
    } catch (err) {
      if (isAbortError(err) || abortController.signal.aborted || session.activeTurn !== turn) {
        if (fullText.trim().length > 0 && !persisted) {
          persisted = true;
          try {
            createMessage(deps.db, session.conversationId, {
              id: messageId,
              sender: 'assistant',
              content: fullText,
            });
            sendEvent(session.ws, { type: 'llm.done', messageId, content: fullText });
          } catch {
            // Conversation may have been deleted.
          }
        }
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      const code = err instanceof LLMProviderError ? 'LLM_ERROR' : 'INTERNAL_ERROR';
      console.error(`[ws][llm] Stream failed:`, msg);
      sendEvent(session.ws, {
        type: 'error',
        code,
        message: msg,
        stage: 'llm',
      });
    } finally {
      if (session.activeTurn === turn) {
        session.activeTurn = null;
        setStatus(session, session.micActive ? 'listening' : 'idle');
      }
    }
  }

  async function finalizeUtterance(
    session: SessionState,
    options?: { skipVadGate?: boolean },
  ): Promise<void> {
    const minBytes = Math.floor((session.sampleRate * 2 * MIN_UTTERANCE_MS) / 1000);
    const audio = concatBytes(session.utteranceChunks);
    const speechOnly = options?.skipVadGate ? audio : concatBytes(session.speechOnlyChunks);
    const stats = {
      speechWindowCount: session.speechWindowCount,
      speechDurationMs: options?.skipVadGate
        ? Math.round((audio.byteLength / (session.sampleRate * 2)) * 1000)
        : Math.round(session.speechDurationMs),
      vadProbMax: session.vadProbMax,
      vadProbMean:
        session.speechWindowCount > 0 ? session.vadProbSum / session.speechWindowCount : 0,
    };
    const fullDurationMs = Math.round((audio.byteLength / (session.sampleRate * 2)) * 1000);
    const speechMetrics = analyzePcmS16le(speechOnly, session.sampleRate);

    session.speechActive = false;
    session.utteranceChunks = [];
    session.utteranceBytes = 0;
    session.speechOnlyChunks = [];
    session.speechWindowCount = 0;
    session.speechDurationMs = 0;
    session.vadProbSum = 0;
    session.vadProbMax = 0;
    session.silenceMs = 0;

    if (audio.byteLength < minBytes) {
      if (vadGate.debugLog) {
        console.log(
          `[ws][vad] Utterance dropped (min_bytes) | ${formatUtteranceMetrics(fullDurationMs, speechMetrics, stats)}`,
        );
      }
      if (!session.activeTurn) {
        setStatus(session, session.micActive ? 'listening' : 'idle');
      }
      return;
    }

    if (!options?.skipVadGate) {
      const gateResult = evaluateUtteranceGate(speechMetrics, stats, vadGate);
      if (!gateResult.accepted) {
        if (vadGate.debugLog) {
          console.log(
            `[ws][vad] Utterance dropped (${gateResult.reason}) | ${formatUtteranceMetrics(fullDurationMs, speechMetrics, stats)}`,
          );
        }
        if (!session.activeTurn) {
          setStatus(session, session.micActive ? 'listening' : 'idle');
        }
        return;
      }
    }

    setStatus(session, 'transcribing');
    const sttAbort = new AbortController();
    session.sttAbortController = sttAbort;
    const sttStartedAt = performance.now();
    try {
      const stt = await deps.inferenceProvider.transcribe(
        audio,
        session.sampleRate,
        sttAbort.signal,
      );
      if (sttAbort.signal.aborted) return;

      const sttMs = Math.round(performance.now() - sttStartedAt);
      const text = stt.text.trim();
      if (vadGate.debugLog) {
        const modeTag = options?.skipVadGate ? 'ptt' : 'vad';
        console.log(
          `[ws][${modeTag}] Utterance accepted | ${formatUtteranceMetrics(fullDurationMs, speechMetrics, stats)} sttMs=${sttMs} stt=${JSON.stringify(text)}`,
        );
      }
      if (!text) {
        if (!session.activeTurn) {
          setStatus(session, session.micActive ? 'listening' : 'idle');
        }
        return;
      }

      const persisted = persistUserTurn(session, text);
      if (!persisted) {
        setStatus(session, session.micActive ? 'listening' : 'idle');
        return;
      }

      sendEvent(session.ws, {
        type: 'transcript.final',
        messageId: persisted.messageId,
        text: persisted.text,
      });

      // Launch assistant turn without blocking vadChain so voice barge-in remains responsive.
      void runAssistantTurn(session, session.ttsEnabled);
    } catch (err) {
      if (isAbortError(err) || sttAbort.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      const code = err instanceof InferenceProviderError ? err.code : 'STT_ERROR';
      console.error(`[ws][stt] Transcription failed:`, msg);
      sendEvent(session.ws, {
        type: 'error',
        code,
        message: msg,
        stage: 'stt',
      });
      if (!session.activeTurn) {
        setStatus(session, session.micActive ? 'listening' : 'idle');
      }
    } finally {
      if (session.sttAbortController === sttAbort) {
        session.sttAbortController = null;
      }
    }
  }

  function enqueueVadWindow(session: SessionState, windowBytes: Uint8Array): void {
    const windowMs = (windowBytes.byteLength / (session.sampleRate * 2)) * 1000;

    session.vadChain = session.vadChain.then(async () => {
      if (!session.micActive && !session.speechActive) return;

      let isSpeech = false;
      let probability = 0;
      try {
        const vad = await deps.inferenceProvider.detectSpeech(windowBytes, session.sampleRate);
        isSpeech = vad.isSpeech;
        probability = vad.probability;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = err instanceof InferenceProviderError ? err.code : 'VAD_ERROR';
        console.error(`[ws][vad] Detection failed:`, msg);
        sendEvent(session.ws, {
          type: 'error',
          code,
          message: msg,
          stage: 'vad',
        });
        return;
      }

      if (isSpeech) {
        if (vadGate.debugLog && !session.speechActive) {
          const wMetrics = analyzePcmS16le(windowBytes, session.sampleRate);
          console.log(
            `[ws][vad] Onset window | prob=${probability.toFixed(2)} rms=${wMetrics.rmsDbfs.toFixed(1)}dBFS peak=${wMetrics.peakDbfs.toFixed(1)}dBFS zcr=${wMetrics.zcr.toFixed(3)}`,
          );
        }
        if (session.activeTurn) {
          cancelActiveTurn(session, 'barge_in');
        }
        if (!session.speechActive) {
          session.speechActive = true;
          session.silenceMs = 0;
          if (session.preRollChunks.length > 0) {
            session.utteranceChunks.push(...session.preRollChunks);
            session.utteranceBytes += session.preRollBytes;
            session.preRollChunks = [];
            session.preRollBytes = 0;
          }
        } else {
          session.silenceMs = 0;
        }
        session.utteranceChunks.push(windowBytes);
        session.utteranceBytes += windowBytes.byteLength;
        session.speechOnlyChunks.push(windowBytes);
        session.speechWindowCount += 1;
        session.speechDurationMs += windowMs;
        session.vadProbSum += probability;
        if (probability > session.vadProbMax) {
          session.vadProbMax = probability;
        }
      } else if (session.speechActive) {
        session.utteranceChunks.push(windowBytes);
        session.utteranceBytes += windowBytes.byteLength;
        session.silenceMs += windowMs;
        if (session.silenceMs >= SILENCE_HANGOVER_MS) {
          await finalizeUtterance(session);
        }
      } else {
        appendPreRoll(session, windowBytes);
      }
    });
  }

  function handleAudioBytes(session: SessionState, chunk: Uint8Array): void {
    if (!session.micActive || chunk.byteLength === 0) return;

    if (session.micMode === 'ptt') {
      session.speechActive = true;
      session.utteranceChunks.push(chunk);
      session.utteranceBytes += chunk.byteLength;
      return;
    }

    session.pendingVadChunks.push(chunk);
    session.pendingVadBytes += chunk.byteLength;

    const windowByteSize = Math.floor((session.sampleRate * 2 * VAD_WINDOW_MS) / 1000);
    if (session.pendingVadBytes < windowByteSize) return;

    const combined = concatBytes(session.pendingVadChunks);
    let offset = 0;
    while (offset + windowByteSize <= combined.byteLength) {
      const slice = combined.slice(offset, offset + windowByteSize);
      enqueueVadWindow(session, slice);
      offset += windowByteSize;
    }

    const remainder = combined.slice(offset);
    session.pendingVadChunks = remainder.byteLength > 0 ? [remainder] : [];
    session.pendingVadBytes = remainder.byteLength;
  }

  function handleJsonEvent(session: SessionState, event: ClientWsEvent): void {
    switch (event.type) {
      case 'mic.start': {
        if (session.activeTurn) {
          cancelActiveTurn(session, 'barge_in');
        }
        session.micActive = true;
        session.micMode = event.mode === 'ptt' ? 'ptt' : 'vad';
        session.sampleRate =
          Number.isFinite(event.sampleRate) && event.sampleRate >= 8000 ? event.sampleRate : 16000;
        if (event.ttsEnabled !== undefined) {
          session.ttsEnabled = event.ttsEnabled;
        }
        resetAudioBuffers(session);
        setStatus(session, 'listening');
        break;
      }
      case 'mic.stop': {
        const wasPtt = session.micMode === 'ptt';
        session.micActive = false;
        const leftover =
          session.pendingVadBytes > 0 ? concatBytes(session.pendingVadChunks) : null;
        session.pendingVadChunks = [];
        session.pendingVadBytes = 0;

        session.vadChain = session.vadChain.then(async () => {
          if (leftover && session.speechActive) {
            session.utteranceChunks.push(leftover);
            session.utteranceBytes += leftover.byteLength;
          }
          if (session.speechActive && session.utteranceBytes > 0) {
            await finalizeUtterance(session, wasPtt ? { skipVadGate: true } : undefined);
          } else {
            resetAudioBuffers(session);
            if (!session.activeTurn) {
              setStatus(session, 'idle');
            }
          }
        });
        break;
      }
      case 'audio.chunk': {
        if (Number.isFinite(event.sampleRate) && event.sampleRate >= 8000) {
          session.sampleRate = event.sampleRate;
        }
        break;
      }
      case 'text.message': {
        const content = event.content?.trim();
        if (!content) {
          sendEvent(session.ws, {
            type: 'error',
            code: 'VALIDATION_ERROR',
            message: 'text.message content must be non-empty',
            stage: 'ws',
          });
          return;
        }
        if (session.activeTurn) {
          cancelActiveTurn(session, 'user_stop');
        }
        const ttsEnabled = event.ttsEnabled ?? session.ttsEnabled;
        const persisted = persistUserTurn(session, content);
        if (!persisted) return;
        sendEvent(session.ws, {
          type: 'transcript.final',
          messageId: persisted.messageId,
          text: persisted.text,
        });
        void runAssistantTurn(session, ttsEnabled);
        break;
      }
      case 'turn.regenerate': {
        if (session.activeTurn) {
          cancelActiveTurn(session, 'user_stop');
        }
        const ttsEnabled = event.ttsEnabled ?? session.ttsEnabled;
        void runAssistantTurn(session, ttsEnabled);
        break;
      }
      case 'tts.config': {
        session.ttsEnabled = Boolean(event.enabled);
        break;
      }
      case 'pipeline.cancel': {
        cancelActiveTurn(session, event.reason ?? 'user_stop');
        break;
      }
    }
  }

  return {
    tryUpgrade(
      req: Request,
      url: URL,
      server: Server<WsConnectionData> | undefined,
      corsHeaders: HeadersInit,
    ): { handled: boolean; response?: Response } {
      const match = /^\/ws\/session\/([^/]+)$/.exec(url.pathname);
      if (!match) return { handled: false };

      const conversationId = decodeURIComponent(match[1]!);
      const conversation = getConversationById(deps.db, conversationId);
      if (!conversation) {
        return {
          handled: true,
          response: Response.json(
            { error: `Conversation "${conversationId}" not found`, code: 'CONVERSATION_NOT_FOUND' },
            { status: 404, headers: corsHeaders },
          ),
        };
      }

      if (!server) {
        return {
          handled: true,
          response: Response.json(
            { error: 'WebSocket server is not available', code: 'WS_UNAVAILABLE' },
            { status: 500, headers: corsHeaders },
          ),
        };
      }

      const upgraded = server.upgrade(req, { data: { conversationId } });
      if (!upgraded) {
        return {
          handled: true,
          response: Response.json(
            { error: 'WebSocket upgrade failed', code: 'WS_UPGRADE_FAILED' },
            { status: 400, headers: corsHeaders },
          ),
        };
      }
      return { handled: true };
    },

    websocket: {
      open(ws: ServerWebSocket<WsConnectionData>) {
        const session: SessionState = {
          ws,
          conversationId: ws.data.conversationId,
          micActive: false,
          micMode: 'vad',
          sampleRate: 16000,
          ttsEnabled: true,
          status: 'idle',
          pendingVadChunks: [],
          pendingVadBytes: 0,
          preRollChunks: [],
          preRollBytes: 0,
          speechActive: false,
          utteranceChunks: [],
          utteranceBytes: 0,
          speechOnlyChunks: [],
          speechWindowCount: 0,
          speechDurationMs: 0,
          vadProbSum: 0,
          vadProbMax: 0,
          silenceMs: 0,
          vadChain: Promise.resolve(),
          sttAbortController: null,
          activeTurn: null,
        };
        sessions.set(ws, session);
        sendEvent(ws, { type: 'pipeline.status', status: 'idle' });
      },

      message(ws: ServerWebSocket<WsConnectionData>, raw: string | Buffer | ArrayBufferView) {
        const session = sessions.get(ws);
        if (!session) return;

        if (typeof raw === 'string') {
          let parsed: ClientWsEvent;
          try {
            parsed = JSON.parse(raw) as ClientWsEvent;
          } catch {
            sendEvent(ws, {
              type: 'error',
              code: 'INVALID_JSON',
              message: 'WebSocket message must be valid JSON',
              stage: 'ws',
            });
            return;
          }
          handleJsonEvent(session, parsed);
          return;
        }

        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice();
        handleAudioBytes(session, bytes);
      },

      close(ws: ServerWebSocket<WsConnectionData>) {
        const session = sessions.get(ws);
        if (!session) return;
        session.micActive = false;
        if (session.sttAbortController) {
          session.sttAbortController.abort();
          session.sttAbortController = null;
        }
        if (session.activeTurn) {
          session.activeTurn.abortController.abort();
          session.activeTurn = null;
        }
        sessions.delete(ws);
      },
    },
  };
}
