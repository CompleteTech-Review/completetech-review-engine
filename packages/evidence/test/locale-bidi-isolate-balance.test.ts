import { describe, expect, it } from 'vitest';
import {
  analyzeLocaleBidiIsolateBalance,
  type LocaleBidiSegment,
} from '../src/locale-bidi-isolate-balance.js';

const loc = { file: 'locales/ar.json', line: 4, column: 8 };
const message = (key: string, segments: LocaleBidiSegment[], complete = true) => ({
  key,
  location: loc,
  status: 'parsed' as const,
  segments,
  complete,
});
const text = (value: string) => ({ kind: 'text' as const, value });
const interpolation = { kind: 'interpolation' as const };

describe('offline bidi isolate balance', () => {
  it('accepts balanced nested isolates around interpolation', () => {
    const result = analyzeLocaleBidiIsolateBalance({
      messages: [
        message('greeting', [text('\u2066hello '), interpolation, text('\u2068name\u2069\u2069')]),
      ],
    });
    expect(result).toMatchObject({
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('finds an unclosed isolate in one alternative without joining sibling paths', () => {
    const result = analyzeLocaleBidiIsolateBalance({
      messages: [
        message('count', [
          {
            kind: 'choice',
            complete: true,
            branches: [
              { selector: 'one', segments: [text('\u2066one\u2069')] },
              { selector: 'other', segments: [text('\u2067many')] },
            ],
          },
        ]),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unclosed-isolate',
        messageKey: 'count',
        isolate: 'RLI',
        location: loc,
      }),
    ]);
  });

  it('reports the message-level index for an isolate inside a choice branch', () => {
    const result = analyzeLocaleBidiIsolateBalance({
      messages: [
        message('count', [
          text('hello'),
          {
            kind: 'choice',
            complete: true,
            branches: [{ selector: 'other', segments: [text('\u2067many')] }],
          },
        ]),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unclosed-isolate',
        messageKey: 'count',
        segmentIndex: 1,
        branchPath: ['other'],
      }),
    ]);
  });

  it('keeps adjacent messages independent and ignores ordinary RTL text', () => {
    const result = analyzeLocaleBidiIsolateBalance({
      messages: [message('bad', [text('\u2066open')]), message('arabic', [text('مرحبا بالعالم')])],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ messageKey: 'bad', code: 'unclosed-isolate' }),
    ]);
  });

  it('marks incomplete branch data uncertain while checking supplied paths', () => {
    const result = analyzeLocaleBidiIsolateBalance({
      messages: [
        message('partial', [
          {
            kind: 'choice',
            complete: false,
            branches: [{ selector: 'known', segments: [text('\u2069')] }],
          },
        ]),
      ],
    });
    expect(result.status).toBe('uncertain');
    expect(result.diagnostics).toMatchObject([{ code: 'unmatched-pdi', messageKey: 'partial' }]);
    expect(result.uncertainty).toEqual(['incomplete-branches']);
  });
});
