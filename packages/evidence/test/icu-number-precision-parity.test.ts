import { describe, expect, it } from 'vitest';
import {
  compareIcuNumberPrecisionParity,
  type IcuNumberPrecisionArgument,
  type IcuNumberPrecisionObservation,
} from '../src/icu-number-precision-parity.js';

const loc = (line: number) => ({ file: 'messages.json', line, column: 2 });
const obs = (
  id: string,
  args: readonly IcuNumberPrecisionArgument[],
  line = 1,
): IcuNumberPrecisionObservation => ({
  id,
  location: loc(line),
  status: 'parsed',
  arguments: args,
});
const num = (name: string, skeleton?: string): IcuNumberPrecisionArgument => ({
  name,
  kind: 'number',
  ...(skeleton !== undefined ? { formatting: { status: 'available', skeleton } } : {}),
});
const run = (
  source: readonly IcuNumberPrecisionObservation[],
  target: readonly IcuNumberPrecisionObservation[],
  requiredMessageIds: readonly string[] = ['price'],
) =>
  compareIcuNumberPrecisionParity({
    targetLocale: 'fr-FR',
    source,
    target,
    requiredMessageIds,
    sourceComplete: true,
    targetComplete: true,
  });

describe('ICU number precision parity', () => {
  it('identifies integer rounding substitution with static_tool ceiling and no message bodies', () => {
    const result = run(
      [obs('price', [num('amount', 'currency/USD .00')])],
      [obs('price', [num('amount', 'currency/EUR precision-integer')], 4)],
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'integer-rounding-substituted',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(4),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
        targetPrecision: { minFractionDigits: 0, maxFractionDigits: 0 },
        sourceSkeleton: 'currency/USD .00',
        targetSkeleton: 'currency/EUR precision-integer',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Total is');
  });

  it('allows equivalent skeleton spellings and keeps currency, scale, and grouping separate', () => {
    expect(
      run(
        [obs('price', [num('amount', ':: currency/USD   scale/100   group-auto   .')])],
        [obs('price', [num('amount', 'precision-integer group-off currency/EUR scale/1')])],
      ).diagnostics,
    ).toEqual([]);

    expect(
      run(
        [obs('price', [num('amount', 'currency/USD .00')])],
        [obs('price', [num('amount', ':: .00   group-min2   currency/EUR   scale/10')])],
      ).diagnostics,
    ).toEqual([]);

    expect(
      run(
        [obs('price', [num('amount', 'precision-unlimited')])],
        [obs('price', [num('amount', '.*')])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('detects explicit zero digit changes, widened ranges, and narrowed ranges', () => {
    const droppedZero = run(
      [obs('price', [num('amount', '.0')])],
      [obs('price', [num('amount', '.#')])],
    );
    expect(droppedZero.diagnostics).toEqual([
      {
        code: 'precision-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 1, maxFractionDigits: 1 },
        targetPrecision: { minFractionDigits: 0, maxFractionDigits: 1 },
        sourceSkeleton: '.0',
        targetSkeleton: '.#',
      },
    ]);

    const widened = run(
      [obs('price', [num('amount', '.00')])],
      [obs('price', [num('amount', '.00##')])],
    );
    expect(widened.diagnostics).toEqual([
      {
        code: 'precision-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
        targetPrecision: { minFractionDigits: 2, maxFractionDigits: 4 },
        sourceSkeleton: '.00',
        targetSkeleton: '.00##',
      },
    ]);

    const narrowed = run(
      [obs('price', [num('amount', '.00##')])],
      [obs('price', [num('amount', '.00')])],
    );
    expect(narrowed.diagnostics).toEqual([
      {
        code: 'precision-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 4 },
        targetPrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
        sourceSkeleton: '.00##',
        targetSkeleton: '.00',
      },
    ]);

    const unbounded = run(
      [obs('price', [num('amount', '.00')])],
      [obs('price', [num('amount', '.00+')])],
    );
    expect(unbounded.diagnostics[0]).toMatchObject({
      code: 'precision-changed',
      sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
      targetPrecision: { minFractionDigits: 2, maxFractionDigits: null },
    });
  });

  it('compares two occurrences of the same argument in separate branches independently', () => {
    const source = obs('price', [
      {
        name: 'mode',
        kind: 'select',
        branches: [
          { selector: 'exact', arguments: [num('amount', '.00')] },
          { selector: 'rounded', arguments: [num('amount', 'precision-integer')] },
        ],
      },
    ]);
    const target = obs('price', [
      {
        name: 'mode',
        kind: 'select',
        branches: [
          { selector: 'rounded', arguments: [num('amount', '.')] },
          { selector: 'exact', arguments: [num('amount', '.0')] },
        ],
      },
    ]);
    expect(run([source], [target]).diagnostics).toEqual([
      {
        code: 'precision-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: ['mode', 'exact'],
        sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
        targetPrecision: { minFractionDigits: 1, maxFractionDigits: 1 },
        sourceSkeleton: '.00',
        targetSkeleton: '.0',
      },
    ]);
  });

  it('ignores reordered arguments and reordered matching repeated occurrences in the same branch', () => {
    const result = run(
      [obs('price', [num('tax', '.00'), num('amount', '.00'), num('amount', '.0')])],
      [obs('price', [num('amount', '.0'), num('amount', '.00'), num('tax', 'currency/EUR .00')])],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('aligns a single unmatched pair in the same branch and returns uncertainty when ambiguous', () => {
    const unique = run(
      [obs('price', [num('amount', '.00'), num('amount', '.0')])],
      [obs('price', [num('amount', '.00'), num('amount', 'precision-integer')])],
    );
    expect(unique.diagnostics).toEqual([
      {
        code: 'integer-rounding-substituted',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 1, maxFractionDigits: 1 },
        targetPrecision: { minFractionDigits: 0, maxFractionDigits: 0 },
        sourceSkeleton: '.0',
        targetSkeleton: 'precision-integer',
      },
    ]);

    const ambiguous = run(
      [obs('price', [num('amount', '.00'), num('amount', '.0')])],
      [obs('price', [num('amount', '.000'), num('amount', 'precision-integer')])],
    );
    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'precision-alignment-ambiguous',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourceCount: 2,
        targetCount: 2,
        reason: 'multiple-unmatched-occurrences-in-same-branch',
      },
    ]);
  });

  it('reports unsupported significant-digit, mixed, increment, and currency precision modes', () => {
    const significant = run(
      [obs('price', [num('amount', '.00')])],
      [obs('price', [num('amount', '@@@')])],
    );
    expect(significant.diagnostics).toEqual([
      {
        code: 'precision-mode-unsupported',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        targetSkeleton: '@@@',
        reason: 'target-significant-digits-unsupported',
      },
    ]);

    const mixedSlash = run(
      [obs('price', [num('amount', '.00/@@@')])],
      [obs('price', [num('amount', '.00')])],
    );
    expect(mixedSlash.diagnostics).toEqual([
      {
        code: 'precision-mode-unsupported',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourceSkeleton: '.00/@@@',
        reason: 'source-mixed-precision-unsupported',
      },
    ]);

    const mixedTokens = run(
      [obs('price', [num('amount', '.00 @@')])],
      [obs('price', [num('amount', '.00')])],
    );
    expect(mixedTokens.diagnostics[0]).toMatchObject({
      code: 'precision-mode-unsupported',
      reason: 'source-mixed-precision-unsupported',
    });

    const increment = run(
      [obs('price', [num('amount', 'precision-increment/0.05')])],
      [obs('price', [num('amount', '.00')])],
    );
    expect(increment.diagnostics[0]).toMatchObject({
      code: 'precision-mode-unsupported',
      reason: 'source-precision-increment-unsupported',
    });

    const currencyMode = run(
      [obs('price', [num('amount', 'precision-currency-standard')])],
      [obs('price', [num('amount', '.00')])],
    );
    expect(currencyMode.diagnostics[0]).toMatchObject({
      code: 'precision-mode-unsupported',
      reason: 'source-precision-currency-mode-unsupported',
    });
  });

  it('distinguishes unspecified precision from unavailable metadata and named styles', () => {
    const dropped = run(
      [obs('price', [num('amount', 'currency/USD .00')])],
      [obs('price', [num('amount', 'currency/EUR')])],
    );
    expect(dropped.diagnostics).toEqual([
      {
        code: 'precision-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        sourcePrecision: { minFractionDigits: 2, maxFractionDigits: 2 },
        targetUnspecified: true,
        sourceSkeleton: 'currency/USD .00',
        targetSkeleton: 'currency/EUR',
      },
    ]);

    const namedStyle = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', style: 'currency' },
          },
        ]),
      ],
      [obs('price', [num('amount', 'currency/EUR .00')])],
    );
    expect(namedStyle.diagnostics).toEqual([
      {
        code: 'precision-metadata-unavailable',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        reason: 'source-named-style-without-skeleton',
      },
    ]);

    const unavailable = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'unavailable', reason: 'parser-omitted' },
          },
        ]),
      ],
      [obs('price', [num('amount', '.00')])],
    );
    expect(unavailable.diagnostics).toEqual([
      {
        code: 'precision-metadata-unavailable',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        path: [],
        reason: 'source-parser-omitted',
      },
    ]);
  });

  it('handles missing messages, unsupported syntax, duplicate IDs, and deterministic ordering', () => {
    const missing = run([obs('a', [num('n', '.00')])], [], ['b', 'a']);
    expect(missing.diagnostics.map((d) => [d.messageId, d.code])).toEqual([
      ['a', 'missing-message'],
      ['b', 'missing-message'],
    ]);

    const unsupported = run(
      [obs('price', [num('amount', '.00')])],
      [{ id: 'price', location: loc(2), status: 'unsupported', reason: 'custom-icu-syntax' }],
    );
    expect(unsupported.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        reason: 'custom-icu-syntax',
      },
    ]);

    expect(() => run([obs('price', []), obs('price', [])], [obs('price', [])])).toThrow(
      'duplicate message id',
    );
  });
});
