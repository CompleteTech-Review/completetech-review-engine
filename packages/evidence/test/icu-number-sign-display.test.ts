import { describe, expect, it } from 'vitest';
import type {
  IcuFormatStyleArgument,
  IcuFormatStyleObservation,
} from '../src/icu-format-style-parity.js';
import {
  compareIcuNumberSignDisplay,
  ICU_NUMBER_SIGN_DISPLAY_LIMITS,
  ICU_NUMBER_SIGN_DISPLAY_VERSION,
} from '../src/icu-number-sign-display.js';

const loc = (file: string, line: number, column = 3) => ({ file, line, column });

const obs = (
  id: string,
  args: readonly IcuFormatStyleArgument[],
  file = 'en.json',
  line = 1,
): IcuFormatStyleObservation => ({
  id,
  location: loc(file, line),
  status: 'parsed',
  arguments: args,
});

const num = (name: string, skeleton: string): IcuFormatStyleArgument => ({
  name,
  kind: 'number',
  formatting: { status: 'available', skeleton },
});

const run = (
  source: readonly IcuFormatStyleObservation[],
  target: readonly IcuFormatStyleObservation[],
  requiredMessageIds: readonly string[] = ['balance'],
  sourceComplete = true,
  targetComplete = true,
) =>
  compareIcuNumberSignDisplay({
    targetLocale: 'de-DE',
    source,
    target,
    requiredMessageIds,
    sourceComplete,
    targetComplete,
  });

describe('ICU number skeleton sign display', () => {
  it('reports sign-preserving to sign-never with exact source and target locations', () => {
    const result = run(
      [obs('balance', [num('amount', ':: currency/USD .00 sign-accounting')], 'src/en.json', 12)],
      [obs('balance', [num('amount', ':: currency/EUR .00 sign-never')], 'src/de.json', 27)],
    );

    expect(result.validatorVersion).toBe(ICU_NUMBER_SIGN_DISPLAY_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.targetLocale).toBe('de-DE');
    expect(result.diagnostics).toEqual([
      {
        code: 'sign-display-lost',
        messageId: 'balance',
        sourceLocation: loc('src/en.json', 12),
        targetLocation: loc('src/de.json', 27),
        argument: 'amount',
        path: [],
        sourceSignDisplay: 'sign-accounting',
        targetSignDisplay: 'sign-never',
        sourceSkeleton: 'currency/USD .00 sign-accounting',
        targetSkeleton: 'currency/EUR .00 sign-never',
        sourceExplicit: true,
        targetExplicit: true,
      },
    ]);
  });

  it('reports implicit default sign-auto to explicit sign-never', () => {
    const result = run(
      [obs('balance', [num('amount', 'currency/USD .00')], 'en.json', 5)],
      [obs('balance', [num('amount', 'currency/USD .00 sign-never')], 'de.json', 9)],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'sign-display-lost',
        messageId: 'balance',
        sourceLocation: loc('en.json', 5),
        targetLocation: loc('de.json', 9),
        argument: 'amount',
        path: [],
        sourceSignDisplay: 'sign-auto',
        targetSignDisplay: 'sign-never',
        sourceSkeleton: 'currency/USD .00',
        targetSkeleton: 'currency/USD .00 sign-never',
        sourceExplicit: false,
        targetExplicit: true,
      },
    ]);
  });

  it('skips unrelated precision, grouping, and currency changes', () => {
    const result = run(
      [obs('balance', [num('amount', 'currency/USD .00 group-auto')])],
      [obs('balance', [num('amount', 'currency/EUR .000 group-off')])],
    );
    expect(result.diagnostics).toEqual([]);

    const bothPreserving = run(
      [obs('balance', [num('amount', 'currency/USD .00 sign-accounting')])],
      [obs('balance', [num('amount', 'currency/EUR .000 group-min2 sign-accounting-except-zero')])],
    );
    expect(bothPreserving.diagnostics).toEqual([]);
  });

  it('handles all supported accounting and sign-preserving styles', () => {
    const preserving = [
      'sign-auto',
      'sign-always',
      'sign-except-zero',
      'sign-accounting',
      'sign-accounting-always',
      'sign-accounting-except-zero',
      'sign-negative',
      'sign-accounting-negative',
    ];
    for (const token of preserving) {
      const lost = run(
        [obs('balance', [num('amount', `currency/USD ${token}`)])],
        [obs('balance', [num('amount', 'currency/USD sign-never')])],
      );
      expect(lost.diagnostics).toHaveLength(1);
      expect(lost.diagnostics[0]?.code).toBe('sign-display-lost');
      expect(lost.diagnostics[0]?.sourceSignDisplay).toBe(token);
      expect(lost.diagnostics[0]?.targetSignDisplay).toBe('sign-never');

      const reverse = run(
        [obs('balance', [num('amount', 'currency/USD sign-never')])],
        [obs('balance', [num('amount', `currency/USD ${token}`)])],
      );
      expect(reverse.diagnostics).toEqual([]);
    }
  });

  it('allows unchanged sign-never and clean reverse change to default', () => {
    const unchanged = run(
      [obs('balance', [num('amount', 'currency/USD .00 sign-never')])],
      [obs('balance', [num('amount', 'sign-never .000 currency/EUR')])],
    );
    expect(unchanged.diagnostics).toEqual([]);

    const reverseToDefault = run(
      [obs('balance', [num('amount', 'currency/USD sign-never')])],
      [obs('balance', [num('amount', 'currency/USD .00')])],
    );
    expect(reverseToDefault.diagnostics).toEqual([]);
  });

  it('ignores reordered tokens when sign display is preserved', () => {
    const result = run(
      [obs('balance', [num('amount', 'currency/USD .00 group-auto sign-accounting')])],
      [obs('balance', [num('amount', 'sign-accounting group-auto currency/USD .00')])],
    );
    expect(result.diagnostics).toEqual([]);

    const reorderedLoss = run(
      [obs('balance', [num('amount', 'sign-always currency/USD .00')])],
      [obs('balance', [num('amount', '.00 sign-never currency/USD')])],
    );
    expect(reorderedLoss.diagnostics).toHaveLength(1);
    expect(reorderedLoss.diagnostics[0]?.code).toBe('sign-display-lost');
  });

  it('isolates repeated argument names in distinct selector branches', () => {
    const source = obs(
      'balance',
      [
        {
          name: 'entry',
          kind: 'select',
          branches: [
            { selector: 'debit', arguments: [num('amount', 'currency/USD sign-accounting')] },
            { selector: 'credit', arguments: [num('amount', 'currency/USD sign-never')] },
            { selector: 'memo', arguments: [num('amount', 'currency/USD sign-always')] },
          ],
        },
      ],
      'en.json',
      10,
    );
    const target = obs(
      'balance',
      [
        {
          name: 'entry',
          kind: 'select',
          branches: [
            { selector: 'memo', arguments: [num('amount', 'sign-always currency/EUR')] },
            { selector: 'credit', arguments: [num('amount', 'sign-never currency/EUR')] },
            { selector: 'debit', arguments: [num('amount', 'currency/EUR sign-never')] },
          ],
        },
      ],
      'de.json',
      22,
    );

    const result = run([source], [target]);
    expect(result.diagnostics).toEqual([
      {
        code: 'sign-display-lost',
        messageId: 'balance',
        sourceLocation: loc('en.json', 10),
        targetLocation: loc('de.json', 22),
        argument: 'amount',
        path: ['entry', 'debit'],
        sourceSignDisplay: 'sign-accounting',
        targetSignDisplay: 'sign-never',
        sourceSkeleton: 'currency/USD sign-accounting',
        targetSkeleton: 'currency/EUR sign-never',
        sourceExplicit: true,
        targetExplicit: true,
      },
    ]);
  });

  it('matches repeated same-name numeric arguments in the same branch as a multiset', () => {
    const reordered = run(
      [obs('balance', [num('amount', 'sign-accounting'), num('amount', 'sign-never')])],
      [obs('balance', [num('amount', 'sign-never'), num('amount', 'sign-accounting')])],
    );
    expect(reordered.diagnostics).toEqual([]);
  });

  it('marks unsupported, conflicting, and unavailable styles inconclusive', () => {
    const unsupportedKeyword = run(
      [obs('balance', [num('amount', 'currency/USD sign-accounting')])],
      [obs('balance', [num('amount', 'currency/USD sign-custom')])],
    );
    expect(unsupportedKeyword.diagnostics).toEqual([
      {
        code: 'sign-display-inconclusive',
        messageId: 'balance',
        sourceLocation: loc('en.json', 1),
        targetLocation: loc('en.json', 1),
        argument: 'amount',
        path: [],
        sourceSkeleton: 'currency/USD sign-accounting',
        targetSkeleton: 'currency/USD sign-custom',
        reason: 'unsupported-sign-token',
      },
    ]);

    const unsupportedShorthand = run(
      [obs('balance', [num('amount', 'currency/USD sign-accounting')])],
      [obs('balance', [num('amount', 'currency/USD +_')])],
    );
    expect(unsupportedShorthand.diagnostics[0]).toMatchObject({
      code: 'sign-display-inconclusive',
      reason: 'unsupported-sign-token',
    });

    const conflicting = run(
      [obs('balance', [num('amount', 'currency/USD sign-always sign-never')])],
      [obs('balance', [num('amount', 'currency/USD sign-accounting')])],
    );
    expect(conflicting.diagnostics[0]).toMatchObject({
      code: 'sign-display-inconclusive',
      reason: 'conflicting-sign-tokens',
    });

    const duplicateToken = run(
      [obs('balance', [num('amount', 'currency/USD sign-never sign-never')])],
      [obs('balance', [num('amount', 'currency/USD sign-never')])],
    );
    expect(duplicateToken.diagnostics[0]).toMatchObject({
      code: 'sign-display-inconclusive',
      reason: 'conflicting-sign-tokens',
    });

    const styleWithoutSkeleton = run(
      [
        obs('balance', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', style: 'currency' },
          },
        ]),
      ],
      [obs('balance', [num('amount', 'currency/USD sign-never')])],
    );
    expect(styleWithoutSkeleton.diagnostics[0]).toMatchObject({
      code: 'sign-display-inconclusive',
      reason: 'style-without-skeleton',
    });

    const unavailableMeta = run(
      [
        obs('balance', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'unavailable', reason: 'parser-dropped-skeleton' },
          },
        ]),
      ],
      [obs('balance', [num('amount', 'currency/USD sign-never')])],
    );
    expect(unavailableMeta.diagnostics).toEqual([
      {
        code: 'format-metadata-unavailable',
        messageId: 'balance',
        sourceLocation: loc('en.json', 1),
        targetLocation: loc('en.json', 1),
        argument: 'amount',
        path: [],
        reason: 'source-format-metadata-unavailable',
      },
    ]);

    const syntaxUnavailable = run(
      [obs('balance', [num('amount', 'sign-accounting')])],
      [{ id: 'balance', location: loc('de.json', 4), status: 'unavailable', reason: 'no-ast' }],
    );
    expect(syntaxUnavailable.diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'balance',
        sourceLocation: loc('en.json', 1),
        targetLocation: loc('de.json', 4),
        reason: 'no-ast',
      },
    ]);

    const syntaxUnsupported = run(
      [obs('balance', [num('amount', 'sign-accounting')])],
      [{ id: 'balance', location: loc('de.json', 4), status: 'unsupported', reason: 'custom' }],
    );
    expect(syntaxUnsupported.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'balance',
        sourceLocation: loc('en.json', 1),
        targetLocation: loc('de.json', 4),
        reason: 'custom',
      },
    ]);
  });

  it('handles missing and unknown messages based on completeness flags', () => {
    expect(run([obs('balance', [])], [], ['balance'], true, true).diagnostics).toEqual([
      { code: 'missing-message', messageId: 'balance', sourceLocation: loc('en.json', 1) },
    ]);
    expect(run([], [obs('balance', [])], ['balance'], true, true).diagnostics).toEqual([
      { code: 'missing-source-message', messageId: 'balance', targetLocation: loc('en.json', 1) },
    ]);
    expect(run([obs('balance', [])], [], ['balance'], true, false).diagnostics).toEqual([
      { code: 'unknown-message', messageId: 'balance', sourceLocation: loc('en.json', 1) },
    ]);
  });

  it('enforces input validation and bounds', () => {
    expect(() => run([obs('balance', []), obs('balance', [])], [obs('balance', [])])).toThrow(
      'duplicate message id',
    );

    const tooLong = 'a'.repeat(ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxSelectorLength + 1);
    expect(() => run([obs('balance', [num('amount', tooLong)])], [])).toThrow('resource limit');

    const sparse = new Array<IcuFormatStyleObservation>(1);
    expect(() => run(sparse, [])).toThrow('invalid input');
  });
});
