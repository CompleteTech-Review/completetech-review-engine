import { describe, expect, it } from 'vitest';
import {
  checkI18nextContextPluralMatrix,
  I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS,
  I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION,
} from '../src/i18next-context-plural-matrix.js';

const row = (
  locale: string,
  namespace: string,
  baseKey: string,
  context: string,
  category: string,
  resourceKey: string,
) => ({
  locale,
  namespace,
  baseKey,
  context,
  category,
  resourceKey,
});

describe('i18next context plural matrix evidence', () => {
  it('counts inventory locales and namespaces in the total character limit', () => {
    const { maxTotalCharacters, maxStringLength } = I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS;
    const target = Array.from({ length: 488 }, (_, i) => ({
      locale: String(i).padEnd(maxStringLength, 'l'),
      namespace: String(i).padEnd(maxStringLength, 'n'),
      complete: true,
      keys: [] as string[],
    }));
    const remaining = maxTotalCharacters - 1 - 488 * maxStringLength * 2;
    const input = {
      file: 'f',
      combinations: [],
      requiredCombinations: [],
      target: [
        ...target,
        { locale: 'l', namespace: 'n', complete: true, keys: ['k'.repeat(remaining - 2)] },
      ],
    };
    expect(checkI18nextContextPluralMatrix(input).status).toBe('checked');
    expect(() =>
      checkI18nextContextPluralMatrix({
        ...input,
        target: [...input.target, { locale: 'x', namespace: 'y', complete: true, keys: [] }],
      }),
    ).toThrow('resource limit');
  });
  it('finds a missing context/category pair when that category exists in another context', () => {
    const result = checkI18nextContextPluralMatrix({
      file: 'locales/fr/common.json',
      combinations: [
        row('fr', 'common', 'item', 'formal', 'one', 'item_formal_one'),
        row('fr', 'common', 'item', 'formal', 'other', 'item_formal_other'),
        row('fr', 'common', 'item', 'casual', 'one', 'item_casual_one'),
      ],
      requiredCombinations: [
        { locale: 'fr', namespace: 'common', baseKey: 'item', context: 'formal', category: 'one' },
        {
          locale: 'fr',
          namespace: 'common',
          baseKey: 'item',
          context: 'formal',
          category: 'other',
        },
        { locale: 'fr', namespace: 'common', baseKey: 'item', context: 'casual', category: 'one' },
      ],
      target: [
        {
          locale: 'fr',
          namespace: 'common',
          complete: true,
          keys: ['item_formal_one', 'item_casual_one'],
        },
      ],
    });
    expect(result).toMatchObject({
      validatorVersion: I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-plural-combination',
        locale: 'fr',
        namespace: 'common',
        baseKey: 'item',
        context: 'formal',
        category: 'other',
        resourceKey: 'item_formal_other',
      },
    ]);
  });

  it('uses locale-specific categories and accepts an explicit zero category', () => {
    const result = checkI18nextContextPluralMatrix({
      file: 'locales/matrix.json',
      combinations: [
        row('en', 'common', 'item', 'formal', 'one', 'item_formal_one'),
        row('en', 'common', 'item', 'formal', 'other', 'item_formal_other'),
        row('ar', 'common', 'item', 'formal', 'zero', 'item_formal_zero'),
        row('ar', 'common', 'item', 'formal', 'one', 'item_formal_one'),
        row('ar', 'common', 'item', 'formal', 'other', 'item_formal_other'),
      ],
      requiredCombinations: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'formal', category: 'one' },
        {
          locale: 'en',
          namespace: 'common',
          baseKey: 'item',
          context: 'formal',
          category: 'other',
        },
        { locale: 'ar', namespace: 'common', baseKey: 'item', context: 'formal', category: 'zero' },
        { locale: 'ar', namespace: 'common', baseKey: 'item', context: 'formal', category: 'one' },
        {
          locale: 'ar',
          namespace: 'common',
          baseKey: 'item',
          context: 'formal',
          category: 'other',
        },
      ],
      target: [
        {
          locale: 'en',
          namespace: 'common',
          complete: true,
          keys: ['item_formal_one', 'item_formal_other'],
        },
        {
          locale: 'ar',
          namespace: 'common',
          complete: true,
          keys: ['item_formal_zero', 'item_formal_one', 'item_formal_other'],
        },
      ],
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates namespaces and reports conflicting resolved mappings within a namespace', () => {
    const result = checkI18nextContextPluralMatrix({
      file: 'locales/en/common.json',
      combinations: [
        row('en', 'common', 'item', 'formal', 'one', 'shared'),
        row('en', 'account', 'item', 'formal', 'one', 'shared'),
        row('en', 'common', 'item', 'casual', 'one', 'shared'),
      ],
      requiredCombinations: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'formal', category: 'one' },
        { locale: 'en', namespace: 'account', baseKey: 'item', context: 'formal', category: 'one' },
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'casual', category: 'one' },
      ],
      target: [
        { locale: 'en', namespace: 'common', complete: true, keys: ['shared'] },
        { locale: 'en', namespace: 'account', complete: true, keys: ['shared'] },
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((item) => item.code)).toEqual(['ambiguous-key-mapping']);
  });

  it('keeps absent and incomplete target inventories unknown, and distinguishes absent mapping', () => {
    const input = {
      file: 'locales/fr/common.json',
      combinations: [row('fr', 'common', 'item', 'formal', 'one', 'item_formal_one')],
      requiredCombinations: [
        { locale: 'fr', namespace: 'common', baseKey: 'item', context: 'formal', category: 'one' },
      ],
    };
    expect(checkI18nextContextPluralMatrix({ ...input, target: [] }).diagnostics[0]?.code).toBe(
      'unknown-plural-combination',
    );
    expect(
      checkI18nextContextPluralMatrix({
        ...input,
        target: [{ locale: 'fr', namespace: 'common', complete: false, keys: [] }],
      }).diagnostics[0]?.code,
    ).toBe('unknown-plural-combination');
    expect(
      checkI18nextContextPluralMatrix({
        ...input,
        combinations: [],
        target: [{ locale: 'fr', namespace: 'common', complete: true, keys: [] }],
      }).diagnostics[0]?.code,
    ).toBe('unresolved-plural-combination');
  });

  it('reports a fully populated matrix deterministically', () => {
    const combinations = [
      row('en', 'common', 'item', 'formal', 'one', 'one'),
      row('en', 'common', 'item', 'formal', 'other', 'other'),
    ];
    const requiredCombinations = combinations.map(({ resourceKey: _key, ...required }) => required);
    const input = {
      file: 'locales/en/common.json',
      combinations,
      requiredCombinations,
      target: [{ locale: 'en', namespace: 'common', complete: true, keys: ['other', 'one'] }],
    };
    expect(checkI18nextContextPluralMatrix(input)).toEqual(
      checkI18nextContextPluralMatrix({
        ...input,
        combinations: [...combinations].reverse(),
        requiredCombinations: [...requiredCombinations].reverse(),
      }),
    );
    expect(checkI18nextContextPluralMatrix(input).diagnostics).toEqual([]);
  });
});
