import { describe, expect, it } from 'vitest';
import {
  checkI18nextPluralFamilyCollisions,
  type I18nextPluralFamilyCollisionsInput,
} from '../src/i18next-plural-family-collisions.js';

const base = {
  separators: { key: '_', context: '_' },
  locales: [
    {
      locale: 'en',
      categories: ['one', 'other'] as const,
      namespaces: [{ namespace: 'common', complete: true, keys: ['item_male_one'] }],
    },
  ],
};

describe('i18next plural family collisions', () => {
  it('retains both family identities and the shared concrete key', () => {
    const result = checkI18nextPluralFamilyCollisions({
      ...base,
      families: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'male' },
        { locale: 'en', namespace: 'common', baseKey: 'item_male' },
      ],
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-key-ownership',
        locale: 'en',
        namespace: 'common',
        key: 'item_male_one',
        families: [
          { namespace: 'common', baseKey: 'item', context: 'male', category: 'one' },
          { namespace: 'common', baseKey: 'item_male', category: 'one' },
        ],
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('uses configured separators and explicit base keys without parsing underscores', () => {
    const result = checkI18nextPluralFamilyCollisions({
      separators: { key: '-', context: '~' },
      locales: [
        {
          locale: 'x',
          categories: ['other'],
          namespaces: [
            { namespace: 'n', complete: true, keys: ['ordinary_key-other', 'thing~m-other'] },
          ],
        },
      ],
      families: [
        { locale: 'x', namespace: 'n', baseKey: 'ordinary_key' },
        { locale: 'x', namespace: 'n', baseKey: 'thing', context: 'm' },
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('checks inherited namespaces, keeps locales separate, and deduplicates declarations', () => {
    const input: I18nextPluralFamilyCollisionsInput = {
      separators: { key: '_', context: '_' },
      locales: [
        {
          locale: 'a',
          categories: ['one', 'other'],
          namespaces: [
            { namespace: 'primary', complete: true, keys: [] },
            { namespace: 'shared', complete: true, keys: ['thing_one'] },
          ],
          namespaceFallbacks: { primary: ['shared'] },
        },
        {
          locale: 'b',
          categories: ['other'],
          namespaces: [{ namespace: 'primary', complete: true, keys: ['thing_other'] }],
        },
      ],
      families: [
        { locale: 'a', namespace: 'primary', baseKey: 'thing' },
        { locale: 'a', namespace: 'primary', baseKey: 'thing' },
        { locale: 'a', namespace: 'shared', baseKey: 'thing' },
        { locale: 'b', namespace: 'primary', baseKey: 'thing' },
      ],
    };
    const result = checkI18nextPluralFamilyCollisions(input);
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-key-ownership',
        locale: 'a',
        namespace: 'shared',
        key: 'thing_one',
        families: [
          { namespace: 'primary', baseKey: 'thing', category: 'one' },
          { namespace: 'shared', baseKey: 'thing', category: 'one' },
        ],
      },
    ]);
  });

  it('marks absent category data and incomplete namespace inventories inconclusive', () => {
    const result = checkI18nextPluralFamilyCollisions({
      separators: { key: '_', context: '_' },
      locales: [{ locale: 'a', namespaces: [{ namespace: 'n', complete: false, keys: [] }] }],
      families: [{ locale: 'a', namespace: 'n', baseKey: 'thing' }],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'missing-locale-categories',
      'unknown-key-inventory',
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('finds a context suffix colliding with a plural suffix', () => {
    const result = checkI18nextPluralFamilyCollisions({
      ...base,
      families: [
        { locale: 'en', namespace: 'common', baseKey: 'item', context: 'male' },
        { locale: 'en', namespace: 'common', baseKey: 'item_male' },
      ],
    });
    expect(result.diagnostics[0]).toMatchObject({
      code: 'ambiguous-key-ownership',
      key: 'item_male_one',
      locale: 'en',
      namespace: 'common',
    });
  });
});
