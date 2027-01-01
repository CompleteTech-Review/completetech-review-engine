import { describe, expect, it } from 'vitest';
import { analyzeIcuPluralOffsetDomain } from '../src/icu-plural-offset-domain.js';

const side = (
  locale: string,
  categories: { count: number; category: 'zero' | 'one' | 'two' | 'few' | 'many' | 'other' }[],
  selectors: string[],
  offset = 0,
) => ({ locale, categories, selectors, offset });
const input = (
  source = side('en', [{ count: 1, category: 'one' }], ['one', 'other']),
  target = side('fr', [{ count: 1, category: 'one' }], ['one', 'other']),
  samples = [1],
) => ({
  argument: 'count',
  samples,
  source,
  target,
  provenance: { origin: 'executed' as const, tool: 'icu-parser', version: '1.0' },
});

describe('ICU plural offset sample domain', () => {
  it('reports branches reachable in source but unreachable in target with source witness counts', () => {
    expect(
      analyzeIcuPluralOffsetDomain(
        input(undefined, side('fr', [{ count: 1, category: 'other' }], ['one', 'other'])),
      ),
    ).toMatchObject({
      evidenceLevel: 'static_tool',
      diagnostics: [{ code: 'target-branch-unreachable', selector: 'one', witnessCounts: [1] }],
    });
  });

  it('routes exact selectors before category lookup', () => {
    expect(
      analyzeIcuPluralOffsetDomain(
        input(side('en', [], ['=1', 'one', 'other']), side('fr', [], ['=1', 'one', 'other'])),
      ).diagnostics,
    ).toEqual([]);
  });

  it('uses each side offset before category lookup', () => {
    const result = analyzeIcuPluralOffsetDomain(
      input(
        side('en', [{ count: 1, category: 'one' }], ['one', 'other'], 0),
        side('fr', [{ count: 0, category: 'other' }], ['one', 'other'], 1),
      ),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'target-branch-unreachable', selector: 'one', witnessCounts: [1] },
    ]);
  });

  it('returns missing evidence instead of claiming an unreachable branch', () => {
    expect(
      analyzeIcuPluralOffsetDomain(input(undefined, side('fr', [], ['one', 'other']))).diagnostics,
    ).toEqual([{ code: 'category-evidence-missing', selector: 'count' }]);
  });

  it('deduplicates supplied sample counts and treats zero as a valid sample', () => {
    const result = analyzeIcuPluralOffsetDomain(
      input(
        side('en', [{ count: 0, category: 'zero' }], ['zero', 'other']),
        side('fr', [{ count: 0, category: 'other' }], ['zero', 'other']),
        [0, 0],
      ),
    );
    expect(result.sampleDomain).toEqual([0]);
    expect(result.diagnostics).toMatchObject([{ selector: 'zero', witnessCounts: [0] }]);
  });

  it('uses the explicit rules of distinct locales without locale inference', () => {
    const result = analyzeIcuPluralOffsetDomain(
      input(
        side('en', [{ count: 2, category: 'other' }], ['one', 'other']),
        side('ar', [{ count: 2, category: 'two' }], ['two', 'other']),
        [2],
      ),
    );
    expect(result.sourceLocale).toBe('en');
    expect(result.targetLocale).toBe('ar');
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects repeated selectors and invalid sample domains', () => {
    expect(() =>
      analyzeIcuPluralOffsetDomain(input(undefined, side('fr', [], ['one', 'one', 'other']))),
    ).toThrow('invalid input');
    for (const sample of [-1, 1.5, Number.POSITIVE_INFINITY])
      expect(() => analyzeIcuPluralOffsetDomain(input(undefined, undefined, [sample]))).toThrow(
        'invalid input',
      );
  });

  it('does not grant static_tool to caller claimed observations', () => {
    expect(
      analyzeIcuPluralOffsetDomain({
        ...input(),
        provenance: { origin: 'caller_claimed', tool: 'parser', version: '1' },
      }).evidenceLevel,
    ).toBe('model_inferred');
  });
});
