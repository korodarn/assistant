import type { Server } from 'bun';
import type { ServerConfig } from './config.ts';
import type { AppDatabase } from './db/client.ts';
import { HttpInferenceProvider, type InferenceProvider } from './providers/inference.ts';
import { OpenAICompatibleLLMProvider, type LLMProvider } from './providers/llm.ts';
import { handleApiRequest } from './routes/api.ts';
import { handleChatRequest } from './routes/chat.ts';
import { createWsHandlers, type WsConnectionData } from './routes/ws.ts';

export interface AppDependencies {
  config: ServerConfig;
  db: AppDatabase;
  llmProvider?: LLMProvider;
  inferenceProvider?: InferenceProvider;
}

function buildCorsHeaders(origin: string): HeadersInit {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

/**
 * Builds the HTTP request handler for the server (used by both `Bun.serve` and tests).
 */
export function createApp({ config, db, llmProvider, inferenceProvider }: AppDependencies) {
  const corsHeaders = buildCorsHeaders(config.corsOrigin);
  const resolvedLlmProvider = llmProvider ?? new OpenAICompatibleLLMProvider(config.llm);
  const resolvedInferenceProvider =
    inferenceProvider ?? new HttpInferenceProvider(config.inferenceUrl);
  const wsHandlers = createWsHandlers({
    db,
    llmProvider: resolvedLlmProvider,
    inferenceProvider: resolvedInferenceProvider,
  });

  return {
    websocket: wsHandlers.websocket,
    async fetch(req: Request, server?: Server<WsConnectionData>): Promise<Response> {
      const url = new URL(req.url);

      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        return Response.json(
          {
            status: 'ok',
            service: 'server',
          },
          { headers: corsHeaders },
        );
      }

      const wsUpgrade = wsHandlers.tryUpgrade(req, url, server, corsHeaders);
      if (wsUpgrade.handled) {
        return wsUpgrade.response ?? (undefined as unknown as Response);
      }

      const chatResponse = await handleChatRequest(req, url, db, resolvedLlmProvider, corsHeaders);
      if (chatResponse) {
        return chatResponse;
      }

      const apiResponse = await handleApiRequest(req, url, db, corsHeaders);
      if (apiResponse) {
        return apiResponse;
      }

      return Response.json(
        { error: 'Not Found', path: url.pathname },
        { status: 404, headers: corsHeaders },
      );
    },
  };
}
