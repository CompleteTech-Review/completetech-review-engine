import { describe, expect, it } from 'vitest';
import {
  findI18nextKeySeparatorCollisions,
  type I18nextKeySeparatorCollisionsInput,
} from '../src/i18next-key-separator-collisions.js';

const base = (): I18nextKeySeparatorCollisionsInput => ({
  resources: [
    {
      locale: 'en',
      namespace: 'common',
      tree: { 'menu.title': 'literal', menu: { title: 'nested' } },
      complete: true,
    },
  ],
  requiredKeys: [{ locale: 'en', namespace: 'common', key: 'menu.title' }],
  keySeparator: '.',
});

describe('i18next key separator collisions', () => {
  it('reports distinct literal and nested paths for the required lookup', () => {
    expect(findI18nextKeySeparatorCollisions(base())).toMatchObject({
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'ambiguous-lookup',
          locale: 'en',
          namespace: 'common',
          requiredKey: 'menu.title',
          sourcePaths: [['menu', 'title'], ['menu.title']],
        },
      ],
    });
  });

  it('does not combine nested paths when the key separator is disabled', () => {
    const input = {
      ...base(),
      keySeparator: false as const,
      requiredKeys: [{ locale: 'en', namespace: 'common', key: 'menu.title' }],
    };
    expect(findI18nextKeySeparatorCollisions(input).diagnostics).toEqual([]);
  });

  it('uses a custom separator and keeps locale and namespace identities separate', () => {
    const input = {
      resources: [
        {
          locale: 'en',
          namespace: 'one',
          tree: { 'menu/title': 'a', menu: { title: 'b' } },
          complete: true,
        },
        {
          locale: 'fr',
          namespace: 'one',
          tree: { 'menu/title': 'a', menu: { title: 'b' } },
          complete: true,
        },
        {
          locale: 'en',
          namespace: 'two',
          tree: { 'menu/title': 'a', menu: { title: 'b' } },
          complete: true,
        },
      ],
      requiredKeys: [
        { locale: 'en', namespace: 'one', key: 'menu/title' },
        { locale: 'fr', namespace: 'one', key: 'menu/title' },
        { locale: 'en', namespace: 'two', key: 'menu/title' },
      ],
      keySeparator: '/',
    };
    expect(findI18nextKeySeparatorCollisions(input).diagnostics).toHaveLength(3);
    expect(
      findI18nextKeySeparatorCollisions(input).diagnostics.map((item) => [
        item.locale,
        item.namespace,
      ]),
    ).toEqual([
      ['en', 'one'],
      ['en', 'two'],
      ['fr', 'one'],
    ]);
  });

  it('preserves empty key segments when resolving a required key', () => {
    const input = {
      resources: [
        {
          locale: 'en',
          namespace: 'common',
          tree: { 'a..b': 'literal', a: { '': { b: 'nested' } } },
          complete: true,
        },
      ],
      requiredKeys: [{ locale: 'en', namespace: 'common', key: 'a..b' }],
      keySeparator: '.',
    };
    expect(findI18nextKeySeparatorCollisions(input).diagnostics[0]).toMatchObject({
      requiredKey: 'a..b',
      sourcePaths: [['a', '', 'b'], ['a..b']],
    });
  });

  it('rejects arrays and does not infer absence from incomplete inventories', () => {
    expect(() =>
      findI18nextKeySeparatorCollisions({
        ...base(),
        resources: [
          { locale: 'en', namespace: 'common', tree: { menu: ['nested'] }, complete: true },
        ],
      }),
    ).toThrow();
    const input = {
      ...base(),
      resources: [
        { locale: 'en', namespace: 'common', tree: { 'menu.title': 'literal' }, complete: false },
      ],
    };
    expect(findI18nextKeySeparatorCollisions(input).diagnostics).toEqual([]);
  });

  it('deduplicates required lookups and orders paths and diagnostics deterministically', () => {
    const input = {
      ...base(),
      requiredKeys: [
        { locale: 'en', namespace: 'common', key: 'menu.title' },
        { locale: 'en', namespace: 'common', key: 'menu.title' },
      ],
    };
    expect(findI18nextKeySeparatorCollisions(input).diagnostics).toHaveLength(1);
  });
});
