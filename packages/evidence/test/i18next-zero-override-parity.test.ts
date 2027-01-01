import { describe, expect, it } from 'vitest';
import {
  checkI18nextZeroOverrideParity,
  I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS,
  I18NEXT_ZERO_OVERRIDE_PARITY_VERSION,
} from '../src/i18next-zero-override-parity.js';

const defaultSeparators = {
  contextSeparator: '_',
  pluralSeparator: '_',
} as const;

const pluralSelection = (locale: string, count: number, category: string) => ({
  locale,
  count,
  category,
});

const inventory = (
  locale: string,
  namespace: string,
  keys: readonly string[],
  complete = true,
) => ({
  locale,
  namespace,
  complete,
  keys,
});

describe('i18next zero override parity evidence', () => {
  it('detects loss of an explicit zero override falling back to an ordinary plural category', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [{ locale: 'en', namespace: 'common', baseKey: 'item', count: 0 }],
      before: [inventory('en', 'common', ['item_zero', 'item_one', 'item_other'])],
      after: [inventory('en', 'common', ['item_one', 'item_other'])],
    });

    expect(result).toEqual({
      file: 'locales/en/common.json',
      validatorVersion: I18NEXT_ZERO_OVERRIDE_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'zero-override-lost-to-plural-fallback',
          locale: 'en',
          namespace: 'common',
          baseKey: 'item',
          count: 0,
          ordinaryCategory: 'other',
          beforeWinningKey: 'item_zero',
          afterWinningKey: 'item_other',
        },
      ],
    });
  });

  it('distinguishes unresolved lookup after override loss from plural fallback', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [{ locale: 'en', namespace: 'common', baseKey: 'item', count: 0 }],
      before: [inventory('en', 'common', ['item_zero'])],
      after: [inventory('en', 'common', [])],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'zero-override-lost-unresolved',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        count: 0,
        ordinaryCategory: 'other',
        beforeWinningKey: 'item_zero',
      },
    ]);
  });

  it('uses configured context and plural separators for context-specific overrides', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: { contextSeparator: '-', pluralSeparator: '__' },
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'formal', count: 0 },
      ],
      before: [inventory('en', 'common', ['item-formal__zero', 'item-formal__other'])],
      after: [inventory('en', 'common', ['item-formal__other'])],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'zero-override-lost-to-plural-fallback',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        context: 'formal',
        count: 0,
        ordinaryCategory: 'other',
        beforeWinningKey: 'item-formal__zero',
        afterWinningKey: 'item-formal__other',
      },
    ]);
  });

  it('ignores locales whose ordinary plural category for zero is zero', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/ar/common.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('ar', 0, 'zero')],
      lookups: [{ locale: 'ar', namespace: 'common', baseKey: 'item', count: 0 }],
      before: [inventory('ar', 'common', ['item_zero', 'item_one', 'item_other'])],
      after: [inventory('ar', 'common', ['item_one', 'item_other'])],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores lookups with no count or nonzero counts', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [
        pluralSelection('en', 0, 'other'),
        pluralSelection('en', 1, 'one'),
        pluralSelection('en', 2, 'other'),
      ],
      lookups: [
        { locale: 'en', namespace: 'common', baseKey: 'item' },
        { locale: 'en', namespace: 'common', baseKey: 'item', count: 1 },
        { locale: 'en', namespace: 'common', baseKey: 'item', count: 2 },
      ],
      before: [inventory('en', 'common', ['item_zero', 'item_one', 'item_other'])],
      after: [inventory('en', 'common', ['item_one', 'item_other'])],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not require every language or key to define a zero override', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/matrix.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other'), pluralSelection('fr', 0, 'one')],
      lookups: [
        { locale: 'en', namespace: 'common', baseKey: 'item', count: 0 },
        { locale: 'fr', namespace: 'common', baseKey: 'item', count: 0 },
      ],
      before: [
        inventory('en', 'common', ['item_one', 'item_other']),
        inventory('fr', 'common', ['item_one', 'item_other']),
      ],
      after: [
        inventory('en', 'common', ['item_one', 'item_other']),
        inventory('fr', 'common', ['item_one', 'item_other']),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates identical keys across separate namespaces', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/namespaces.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [
        { locale: 'en', namespace: 'common', baseKey: 'item', count: 0 },
        { locale: 'en', namespace: 'account', baseKey: 'item', count: 0 },
      ],
      before: [
        inventory('en', 'common', ['item_zero', 'item_other']),
        inventory('en', 'account', ['item_zero', 'item_other']),
      ],
      after: [
        inventory('en', 'common', ['item_zero', 'item_other']),
        inventory('en', 'account', ['item_other']),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'zero-override-lost-to-plural-fallback',
        locale: 'en',
        namespace: 'account',
        baseKey: 'item',
        count: 0,
        ordinaryCategory: 'other',
        beforeWinningKey: 'item_zero',
        afterWinningKey: 'item_other',
      },
    ]);
  });

  it('does not report a loss when a moved zero override still wins', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'formal', count: 0 },
      ],
      before: [inventory('en', 'common', ['item_zero', 'item_other'])],
      after: [inventory('en', 'common', ['item_formal_zero', 'item_formal_other', 'item_other'])],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('marks incomplete or absent fallback inventories as inconclusive', () => {
    const base = {
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [{ locale: 'en', namespace: 'common', baseKey: 'item', count: 0 }],
      before: [inventory('en', 'common', ['item_zero', 'item_other'])],
    };

    const incompleteAfter = checkI18nextZeroOverrideParity({
      ...base,
      after: [inventory('en', 'common', ['item_other'], false)],
    });
    expect(incompleteAfter.status).toBe('inconclusive');
    expect(incompleteAfter.diagnostics).toEqual([
      {
        code: 'unknown-zero-override',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        count: 0,
        ordinaryCategory: 'other',
        beforeWinningKey: 'item_zero',
        reason: 'incomplete-after-inventory',
      },
    ]);

    const missingAfter = checkI18nextZeroOverrideParity({ ...base, after: [] });
    expect(missingAfter.status).toBe('inconclusive');
    expect(missingAfter.diagnostics).toEqual([
      {
        code: 'unknown-zero-override',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        count: 0,
        ordinaryCategory: 'other',
        beforeWinningKey: 'item_zero',
        reason: 'missing-after-inventory',
      },
    ]);

    const incompleteBefore = checkI18nextZeroOverrideParity({
      ...base,
      before: [inventory('en', 'common', ['item_other'], false)],
      after: [inventory('en', 'common', ['item_other'])],
    });
    expect(incompleteBefore.status).toBe('inconclusive');
    expect(incompleteBefore.diagnostics).toEqual([
      {
        code: 'unknown-zero-override',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        count: 0,
        ordinaryCategory: 'other',
        reason: 'incomplete-before-inventory',
      },
    ]);
  });

  it('reports missing plural selection for zero count as inconclusive', () => {
    const result = checkI18nextZeroOverrideParity({
      file: 'locales/en/common.json',
      separators: defaultSeparators,
      pluralSelections: [],
      lookups: [{ locale: 'en', namespace: 'common', baseKey: 'item', count: 0 }],
      before: [inventory('en', 'common', ['item_zero', 'item_other'])],
      after: [inventory('en', 'common', ['item_other'])],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-plural-selection',
        locale: 'en',
        namespace: 'common',
        baseKey: 'item',
        count: 0,
        reason: 'plural-selection-missing-for-zero',
      },
    ]);
  });

  it('returns deterministic results regardless of input ordering', () => {
    const lookups = [
      { locale: 'en', namespace: 'b', baseKey: 'k2', count: 0 },
      { locale: 'en', namespace: 'a', baseKey: 'k1', count: 0 },
    ];
    const before = [
      inventory('en', 'b', ['k2_zero', 'k2_other']),
      inventory('en', 'a', ['k1_zero', 'k1_other']),
    ];
    const after = [inventory('en', 'b', ['k2_other']), inventory('en', 'a', ['k1_other'])];

    const first = checkI18nextZeroOverrideParity({
      file: 'locales/all.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups,
      before,
      after,
    });
    const second = checkI18nextZeroOverrideParity({
      file: 'locales/all.json',
      separators: defaultSeparators,
      pluralSelections: [pluralSelection('en', 0, 'other')],
      lookups: [...lookups].reverse(),
      before: [...before].reverse(),
      after: [...after].reverse(),
    });

    expect(first).toEqual(second);
  });

  it('rejects duplicate inventories, conflicting plural selections, and oversized inputs', () => {
    expect(() =>
      checkI18nextZeroOverrideParity({
        file: 'f',
        separators: defaultSeparators,
        pluralSelections: [pluralSelection('en', 0, 'other')],
        lookups: [],
        before: [inventory('en', 'common', []), inventory('en', 'common', [])],
        after: [],
      }),
    ).toThrow('duplicate inventory');

    expect(() =>
      checkI18nextZeroOverrideParity({
        file: 'f',
        separators: defaultSeparators,
        pluralSelections: [pluralSelection('en', 0, 'other'), pluralSelection('en', 0, 'one')],
        lookups: [],
        before: [],
        after: [],
      }),
    ).toThrow('conflicting plural selection');

    expect(() =>
      checkI18nextZeroOverrideParity({
        file: 'x'.repeat(I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxStringLength + 1),
        separators: defaultSeparators,
        pluralSelections: [],
        lookups: [],
        before: [],
        after: [],
      }),
    ).toThrow('resource limit');
  });
});
