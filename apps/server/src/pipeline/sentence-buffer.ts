/**
 * Accumulates streamed LLM tokens and emits complete sentences for low-latency TTS.
 *
 * Splits on sentence-ending punctuation (`.`, `!`, `?`, `…`) followed by whitespace,
 * or on explicit paragraph breaks (`\n\n`). Avoids splitting inside decimal numbers
 * (e.g. `3.14`) or common single-letter/title abbreviations.
 */
export class SentenceBuffer {
  private buffer = '';

  push(token: string): string[] {
    if (!token) return [];
    this.buffer += token;
    return this.extractReady();
  }

  flush(): string[] {
    const remaining = this.buffer.trim();
    this.buffer = '';
    return remaining.length > 0 ? [remaining] : [];
  }

  reset(): void {
    this.buffer = '';
  }

  private extractReady(): string[] {
    const sentences: string[] = [];

    while (true) {
      const splitIndex = this.findNextBoundary(this.buffer);
      if (splitIndex === -1) break;

      const sentence = this.buffer.slice(0, splitIndex).trim();
      this.buffer = this.buffer.slice(splitIndex).replace(/^\s+/, '');
      if (sentence.length > 0) {
        sentences.push(sentence);
      }
    }

    return sentences;
  }

  private findNextBoundary(text: string): number {
    // Check for paragraph break first or sentence-ending punctuation followed by whitespace.
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;

      if (ch === '\n' && text[i + 1] === '\n') {
        return i + 2;
      }

      if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
        // Consume any trailing closing quotes/parens/brackets before whitespace.
        let end = i + 1;
        while (end < text.length && (text[end] === '"' || text[end] === "'" || text[end] === ')' || text[end] === ']')) {
          end++;
        }

        // Require at least one whitespace character after the punctuation so we don't
        // split mid-token (e.g., "3.14", "example.com", or "..." still streaming).
        if (end < text.length && /\s/.test(text[end]!)) {
          // Avoid splitting on decimal numbers like "3. 14" (unlikely) or "e.g." / "Mr."
          if (ch === '.') {
            const prefix = text.slice(0, i);
            if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e)$/i.test(prefix)) {
              continue;
            }
          }
          return end + 1;
        }
      }
    }

    return -1;
  }
}
