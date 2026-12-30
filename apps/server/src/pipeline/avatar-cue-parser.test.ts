import { describe, expect, it } from 'bun:test';
import type { AvatarCuePayload } from '@assistant/shared';
import { AvatarCueParser } from './avatar-cue-parser.ts';

function feedChunks(parser: AvatarCueParser, chunks: string[]) {
  let text = '';
  const cues: ReturnType<AvatarCueParser['push']>['cues'] = [];
  for (const chunk of chunks) {
    const res = parser.push(chunk);
    text += res.text;
    cues.push(...res.cues);
  }
  const tail = parser.flush();
  text += tail.text;
  cues.push(...tail.cues);
  return { text, cues };
}

function splitChars(input: string): string[] {
  return [...input];
}

describe('AvatarCueParser', () => {
  it('parses a single expression tag at the start and trims the redundant space', () => {
    const parser = new AvatarCueParser();
    const res = feedChunks(parser, ['[expr:happy] Hello there!']);
    expect(res.text).toBe('Hello there!');
    expect(res.cues).toEqual([{ expression: 'happy' }]);
  });

  it('parses expression with optional weight and clamps to [0, 1]', () => {
    const parser = new AvatarCueParser();
    const r1 = feedChunks(parser, ['[expr:happy:0.8] Hi']);
    expect(r1.text).toBe('Hi');
    expect(r1.cues).toEqual([{ expression: 'happy', expressionWeight: 0.8 }]);

    parser.reset();
    const r2 = feedChunks(parser, ['[expr:angry:1.7] Hey!']);
    expect(r2.text).toBe('Hey!');
    expect(r2.cues).toEqual([{ expression: 'angry', expressionWeight: 1 }]);

    parser.reset();
    const r3 = feedChunks(parser, ['[expr:sad:-0.3] Oh...']);
    expect(r3.text).toBe('Oh...');
    expect(r3.cues).toEqual([{ expression: 'sad', expressionWeight: 0 }]);
  });

  it('parses a single gesture tag', () => {
    const parser = new AvatarCueParser();
    const res = feedChunks(parser, ['Got it. [gesture:nod] Let us proceed.']);
    expect(res.text).toBe('Got it. Let us proceed.');
    expect(res.cues).toEqual([{ gesture: 'nod' }]);
  });

  it('parses combined whitespace- and comma-separated directives case-insensitively', () => {
    const parser = new AvatarCueParser();
    const r1 = feedChunks(parser, ['[expr:shy gesture:nod] Okay!']);
    expect(r1.text).toBe('Okay!');
    expect(r1.cues).toEqual([{ expression: 'shy', gesture: 'nod' }]);

    parser.reset();
    const r2 = feedChunks(parser, ['[GESTURE:WAVE_R, EXPR:HAPPY:0.9] Welcome!']);
    expect(r2.text).toBe('Welcome!');
    expect(r2.cues).toEqual([
      { expression: 'happy', expressionWeight: 0.9, gesture: 'wave_r' },
    ]);
  });

  it('handles arbitrary partial and 1-char streaming splits identically', () => {
    const input = 'Oh! [expr:surprised:0.75 gesture:wave_l] Really? [expr:wink]';
    const expected: { text: string; cues: AvatarCuePayload[] } = {
      text: 'Oh! Really? ',
      cues: [
        { expression: 'surprised', expressionWeight: 0.75, gesture: 'wave_l' },
        { expression: 'wink' },
      ],
    };

    const byPartial = feedChunks(new AvatarCueParser(), [
      'Oh! [ex',
      'pr:sur',
      'prised:0.75 ges',
      'ture:wave_l] ',
      'Really? [ex',
      'pr:wi',
      'nk]',
    ]);
    expect(byPartial).toEqual(expected);

    const byChar = feedChunks(new AvatarCueParser(), splitChars(input));
    expect(byChar).toEqual(expected);
  });

  it('immediately passes through non-avatar brackets verbatim', () => {
    const parser = new AvatarCueParser();
    const r1 = parser.push('[laughter] Haha!');
    expect(r1.text).toBe('[laughter] Haha!');
    expect(r1.cues).toEqual([]);

    // Confirm streaming immediate flush before closing bracket on non-matching prefix.
    const streaming = new AvatarCueParser();
    expect(streaming.push('[').text).toBe('');
    expect(streaming.push('l').text).toBe('[l');
    expect(streaming.push('aughter]').text).toBe('aughter]');

    // [example] diverges after 'exa'
    const ex = new AvatarCueParser();
    expect(ex.push('[').text).toBe('');
    expect(ex.push('e').text).toBe('');
    expect(ex.push('x').text).toBe('');
    expect(ex.push('a').text).toBe('[exa');
    expect(ex.push('mple]').text).toBe('mple]');
  });

  it('preserves [sigh], [1], [note], [link](url), [invalid], and [expr:bogus]', () => {
    const samples = [
      '[sigh] I suppose so.',
      'See footnote [1] for details.',
      '[note] Remember this.',
      'Check [link](https://example.com) out.',
      '[invalid] text',
      '[expr:bogus] text',
      '[gesture:backflip] text',
      '[expr:happy:notanumber] text',
      '[expr:happy:] text',
    ];

    for (const sample of samples) {
      const res = feedChunks(new AvatarCueParser(), splitChars(sample));
      expect(res.text).toBe(sample);
      expect(res.cues).toEqual([]);
    }
  });

  it('keeps valid directive when mixed with an unknown directive inside one tag', () => {
    const parser = new AvatarCueParser();
    const res = feedChunks(parser, ['[expr:happy gesture:bogus] Hi']);
    expect(res.text).toBe('Hi');
    expect(res.cues).toEqual([{ expression: 'happy' }]);
  });

  it('flushes unclosed trailing tags verbatim on flush()', () => {
    const parser = new AvatarCueParser();
    const p1 = parser.push('Wait [expr:hap');
    expect(p1.text).toBe('Wait ');
    expect(p1.cues).toEqual([]);

    const flushed = parser.flush();
    expect(flushed.text).toBe('[expr:hap');
    expect(flushed.cues).toEqual([]);
  });

  it('flushes buffered tag if it contains a newline or exceeds 80 chars', () => {
    const withNewline = feedChunks(new AvatarCueParser(), [
      '[expr:happy\nstill talking]',
    ]);
    expect(withNewline.text).toBe('[expr:happy\nstill talking]');
    expect(withNewline.cues).toEqual([]);

    const overlong = `[expr:${'a'.repeat(90)}]`;
    const parser = new AvatarCueParser();
    const res = parser.push(overlong);
    expect(res.text).toBe(overlong);
    expect(res.cues).toEqual([]);
  });

  it('handles nested opening bracket before closing bracket', () => {
    const parser = new AvatarCueParser();
    const res = feedChunks(parser, ['[expr:foo [expr:happy] Hello']);
    expect(res.text).toBe('[expr:foo Hello');
    expect(res.cues).toEqual([{ expression: 'happy' }]);
  });

  it('collapses single redundant space cleanly across consecutive tags and mid-word', () => {
    const p1 = feedChunks(new AvatarCueParser(), [
      '[expr:happy] [gesture:nod] Welcome!',
    ]);
    expect(p1.text).toBe('Welcome!');
    expect(p1.cues).toEqual([{ expression: 'happy' }, { gesture: 'nod' }]);

    const p2 = feedChunks(new AvatarCueParser(), [
      'Oh! [expr:surprised] Really?',
    ]);
    expect(p2.text).toBe('Oh! Really?');
    expect(p2.cues).toEqual([{ expression: 'surprised' }]);

    const p3 = feedChunks(new AvatarCueParser(), ['Hello[expr:wink] world']);
    expect(p3.text).toBe('Hello world');
    expect(p3.cues).toEqual([{ expression: 'wink' }]);

    const p4 = feedChunks(new AvatarCueParser(), ['Line 1\n[expr:shy] Line 2']);
    expect(p4.text).toBe('Line 1\nLine 2');
    expect(p4.cues).toEqual([{ expression: 'shy' }]);
  });

  it('resets state cleanly across multiple turns', () => {
    const parser = new AvatarCueParser();
    const turn1 = feedChunks(parser, ['Hello [expr:happy']);
    expect(turn1.text).toBe('Hello [expr:happy');

    parser.reset();
    const turn2 = feedChunks(parser, ['[expr:wink] Fresh turn!']);
    expect(turn2.text).toBe('Fresh turn!');
    expect(turn2.cues).toEqual([{ expression: 'wink' }]);
  });
});
