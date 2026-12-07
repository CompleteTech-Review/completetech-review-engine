import { describe, expect, it } from 'vitest';
import {
  parseReviewCommand,
  REVIEW_COMMAND_HELP,
  REVIEW_COMMAND_LIMITS,
} from '../src/review-command.js';

const fixedHelp = parseReviewCommand('');

function expectHelp(source: unknown): void {
  const result = parseReviewCommand(source);
  expect(result).toBe(fixedHelp);
  expect(result).toEqual({ kind: 'help', help: REVIEW_COMMAND_HELP });
  expect(Object.isFrozen(result)).toBe(true);
}

describe('fixed review-command grammar', () => {
  it.each([
    ['/review', { kind: 'review' }],
    ['/review full', { kind: 'full' }],
    [
      '/review override Reviewed the incomplete evidence',
      { kind: 'override', reason: 'Reviewed the incomplete evidence' },
    ],
    ['/review dismiss Duplicate finding', { kind: 'dismiss', reason: 'Duplicate finding' }],
  ])('recognizes the complete form %s', (source, expected) => {
    const result = parseReviewCommand(source);
    expect(result).toEqual(expected);
    expect(Object.isFrozen(result)).toBe(true);
    expect(parseReviewCommand(source)).toEqual(result);
    expect(Object.keys(result).sort()).toEqual(Object.keys(expected).sort());
  });

  it.each([
    '/reviews',
    '/reviewer',
    '/review-full',
    '/review/full',
    '/reviewfull',
    '/review fullish',
    '/review full extra',
    '/review overrideReason',
    '/review dismissal reason',
    '/review override: reason',
    '/review dismiss/reason',
    '/review full/review',
    '/reviewé',
    '/review\u0301',
    '/Review',
    '/REVIEW',
    '/review Full',
    '/review Override reason',
    '/review Dismiss reason',
    '／review',
    '/revıew',
    '/review unknown',
    '/review: full',
  ])('requires exact case-sensitive complete command words: %s', expectHelp);

  it.each([
    '',
    ' ',
    '/review ',
    ' /review',
    '   /review',
    '    /review',
    '\t/review',
    ' \t/review',
    '/review\tfull',
    '/review  full',
    '/review\u00a0full',
    '/review\u3000full',
    '/review full ',
    '/review override',
    '/review dismiss',
    '/review override ',
    '/review dismiss ',
    '/review override  ',
    '/review dismiss  ',
    '/review override  reason',
    '/review dismiss  reason',
    '/review override reason ',
    '/review dismiss reason ',
    '/review override \u00a0',
    '/review dismiss \u3000',
    '/review override \u00a0reason',
    '/review dismiss reason\u00a0',
    '/review override \u2003reason',
    '/review dismiss reason\u2003',
  ])('rejects padding, ambiguous separators and blank reasons: %j', expectHelp);

  it.each([
    'Please /review',
    'Please use /review full',
    '/review please',
    '> /review',
    '> /review override reason',
    '"/review"',
    "'/review full'",
    '`/review`',
    '`/review dismiss reason`',
    '```/review```',
    '```\n/review\n```',
    '~~~\n/review full\n~~~',
    '    /review override reason',
    '- /review',
    '1. /review',
    '<!-- /review -->',
    '<pre>/review</pre>',
    '/review\n',
    '\n/review',
    '\r\n/review\r\n',
    '/review\n/review full',
    '/review full\r/review',
    '/review full /review',
    '/review override reason\n/review dismiss reason',
    '/review dismiss reason\nexplanation',
    '/review override reason\r\n/review',
  ])('never extracts commands from prose, examples or multiple lines: %j', expectHelp);

  it.each([
    ['NUL', '\u0000'],
    ['tab', '\t'],
    ['LF', '\n'],
    ['CR', '\r'],
    ['DEL', '\u007f'],
    ['C1 control', '\u0085'],
    ['zero width space', '\u200b'],
    ['joiner', '\u200d'],
    ['bidi override', '\u202e'],
    ['bidi isolate', '\u2066'],
    ['BOM', '\ufeff'],
    ['soft hyphen', '\u00ad'],
    ['line separator', '\u2028'],
    ['paragraph separator', '\u2029'],
    ['high surrogate', '\ud800'],
    ['low surrogate', '\udfff'],
  ])('rejects %s anywhere without hiding it through trimming', (_label, character) => {
    expectHelp(`${character}/review`);
    expectHelp(`/review${character}`);
    expectHelp(`/review override a${character}b`);
    expectHelp(`/review dismiss a${character}b`);
  });

  it.each(['override', 'dismiss'] as const)(
    'preserves %s reasons exactly as untrusted data',
    (kind) => {
      const reasons = [
        'x',
        'two  internal spaces',
        'é 漢字 🚀',
        'e\u0301',
        'x\u00a0y\u3000z',
        '\ue000 private-use \u0378 unassigned',
        'Re-run because /review full used a stale head',
        '/review dismiss This is literal reason text',
        '"quoted reason" with `Markdown` and <script>synthetic()</script>',
        '$(synthetic-command) ${untrusted} https://example.invalid/a/b',
      ];
      for (const reason of reasons) {
        const result = parseReviewCommand(`/review ${kind} ${reason}`);
        expect(result).toEqual({ kind, reason });
        expect(Object.keys(result)).toEqual(['kind', 'reason']);
        expect(Object.isFrozen(result)).toBe(true);
      }
    },
  );

  it.each(['override', 'dismiss'] as const)(
    'bounds %s reasons in UTF-8 bytes, without truncation',
    (kind) => {
      const atLimit = ['a'.repeat(1000), 'é'.repeat(500), '🚀'.repeat(250)];
      for (const reason of atLimit) {
        expect(Buffer.byteLength(reason, 'utf8')).toBe(REVIEW_COMMAND_LIMITS.reasonBytes);
        expect(parseReviewCommand(`/review ${kind} ${reason}`)).toEqual({ kind, reason });
        expectHelp(`/review ${kind} ${reason}a`);
      }
      expectHelp(`/review ${kind} ${'é'.repeat(501)}`);
      expectHelp(`/review ${kind} ${'🚀'.repeat(251)}`);
    },
  );

  it('bounds complete input before matching and never truncates it into a command', () => {
    expect(REVIEW_COMMAND_LIMITS).toEqual({ inputBytes: 2048, reasonBytes: 1000 });
    for (const bytes of [2047, 2048, 2049]) {
      const source = '/review override ' + 'a'.repeat(bytes - 17);
      expect(Buffer.byteLength(source, 'utf8')).toBe(bytes);
      expectHelp(source);
    }
    const multibyte = '/review override ' + 'é'.repeat(1015) + 'a';
    expect(multibyte.length).toBeLessThan(REVIEW_COMMAND_LIMITS.inputBytes);
    expect(Buffer.byteLength(multibyte, 'utf8')).toBe(REVIEW_COMMAND_LIMITS.inputBytes);
    expectHelp(multibyte);
    expectHelp(multibyte + 'a');
    expectHelp('/review' + ' '.repeat(REVIEW_COMMAND_LIMITS.inputBytes));
    expectHelp('/review dismiss ' + 'x'.repeat(100_000));
  });

  it('rejects nonstrings without coercion, getters or caller-owned references', () => {
    const hostile = {
      toString: () => {
        throw new Error('must not coerce');
      },
      get reason() {
        throw new Error('must not read caller properties');
      },
    };
    for (const source of [null, undefined, false, 42, Symbol('synthetic'), ['/review'], hostile]) {
      expectHelp(source);
    }
  });

  it('returns the same sanitized help payload for hostile, malformed and oversized input', () => {
    const marker = 'SYNTHETIC_UNTRUSTED_MARKER_1238';
    const hostile = [
      `unknown ${marker}`,
      `/review full ${marker}`,
      `/review override ${marker}\u0000`,
      `/review dismiss ${marker}\n/review`,
      `/review override ${marker.repeat(200)}`,
      `<script>${marker}</script>`,
      `\u202e${marker}`,
    ];
    for (const source of hostile) {
      expectHelp(source);
      expect(JSON.stringify(parseReviewCommand(source))).not.toContain(marker);
    }
    expect(REVIEW_COMMAND_HELP).toContain('`/review`');
    expect(REVIEW_COMMAND_HELP).toContain('`/review full`');
    expect(REVIEW_COMMAND_HELP).toContain('`/review override <reason>`');
    expect(REVIEW_COMMAND_HELP).toContain('`/review dismiss <reason>`');
    expect(REVIEW_COMMAND_HELP).toContain('separate permission, current-head and audit checks');
    expect(REVIEW_COMMAND_HELP).toContain('No override or dismissal has been applied');
  });

  it('owns immutable results and limits without authority or execution receipts', () => {
    expect(Object.isFrozen(REVIEW_COMMAND_LIMITS)).toBe(true);
    expect(Reflect.set(REVIEW_COMMAND_LIMITS, 'reasonBytes', 1)).toBe(false);
    for (const source of [
      '/review',
      '/review full',
      '/review override reason',
      '/review dismiss reason',
      'unknown',
    ]) {
      const result = parseReviewCommand(source);
      expect(Reflect.set(result, 'kind', 'authorized')).toBe(false);
      expect(Reflect.set(result, 'reason', 'changed')).toBe(false);
      expect(Reflect.set(result, 'authorized', true)).toBe(false);
      expect(Reflect.set(result, 'receipt', { applied: true })).toBe(false);
      expect(parseReviewCommand(source)).toEqual(result);
    }
    expect(REVIEW_COMMAND_LIMITS.reasonBytes).toBe(1000);
    expect(Object.keys(fixedHelp)).toEqual(['kind', 'help']);
  });
});
