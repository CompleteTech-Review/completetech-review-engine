import { describe, expect, it } from 'vitest';
import {
  I18NEXT_FALLBACK_SHADOWING_LIMITS,
  I18NEXT_FALLBACK_SHADOWING_VERSION,
  detectI18nextFallbackShadowing,
  type I18nextFallbackShadowingInput,
  type LocaleNamespaceInventory,
} from '../src/i18next-fallback-shadowing.js';

function inv(
  locale: string,
  resources: LocaleNamespaceInventory['resources'],
  namespacesComplete = true,
): LocaleNamespaceInventory {
  return { locale, namespacesComplete, resources };
}

function res(namespace: string, file: string, tree: unknown, complete = true) {
  return { namespace, file, tree, complete };
}

function base(
  overrides: Partial<I18nextFallbackShadowingInput> = {},
): I18nextFallbackShadowingInput {
  return {
    localeChain: ['fr-CA', 'fr', 'en'],
    sourceLocale: 'en',
    namespaces: ['common'],
    requiredKeysByNamespace: { common: [['greeting']] },
    inventories: [
      inv('en', [res('common', 'locales/en/common.json', { greeting: 'Hello {{name}} {{role}}' })]),
      inv('fr', [
        res('common', 'locales/fr/common.json', { greeting: 'Bonjour {{name}}, {{role}}' }),
      ]),
      inv('fr-CA', [res('common', 'locales/fr-CA/common.json', { greeting: 'Allo {{name}}' })]),
    ],
    resolution: {
      interpolation: { prefix: '{{', suffix: '}}' },
      emptyValuePolicy: 'treat-as-present',
    },
    ...overrides,
  };
}

describe('i18next fallback shadowing', () => {
  it('detects direct fallback shadowing and omits translation bodies', () => {
    const result = detectI18nextFallbackShadowing(base());

    expect(result.validatorVersion).toBe(I18NEXT_FALLBACK_SHADOWING_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'fallback-shadowed',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'locales/fr-CA/common.json',
        fallbackLocale: 'fr',
        fallbackFile: 'locales/fr/common.json',
        variable: 'role',
        escaping: 'escaped',
        fallbackKind: 'direct',
        fallbackDistance: 1,
      },
    ]);
    expect(result.keys).toEqual([
      {
        namespace: 'common',
        path: ['greeting'],
        status: 'shadowed',
        resolvedLocale: 'fr-CA',
        fallbackLocale: 'fr',
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('Allo');
    expect(serialized).not.toContain('Bonjour');
    expect(serialized).not.toContain('Hello');
  });

  it('distinguishes transitive fallback when intermediate locale lacks the key', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}} {{count}}' })]),
          inv('fr', [res('common', 'fr/common.json', {})]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: 'Allo {{name}}' })]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'fallback-shadowed',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
        fallbackLocale: 'en',
        fallbackFile: 'en/common.json',
        variable: 'count',
        escaping: 'escaped',
        fallbackKind: 'transitive',
        fallbackDistance: 2,
      },
    ]);
    expect(result.keys[0]).toMatchObject({
      status: 'shadowed',
      resolvedLocale: 'fr-CA',
      fallbackLocale: 'en',
    });
  });

  it('treats reordered variables and repeated tokens as compatible', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hi {{a}} and {{b}} ({{a}})' })]),
          inv('fr', [res('common', 'fr/common.json', { greeting: '{{b}} puis {{a}}' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: '{{b}} - {{a}} - {{b}}' })]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.keys).toEqual([
      {
        namespace: 'common',
        path: ['greeting'],
        status: 'compatible',
        resolvedLocale: 'fr-CA',
      },
    ]);
  });

  it('isolates repeated key paths across namespaces with deterministic ordering', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        namespaces: ['errors', 'common'],
        requiredKeysByNamespace: {
          common: [['title']],
          errors: [['title']],
        },
        inventories: [
          inv('en', [
            res('common', 'en/common.json', { title: 'Home {{user}}' }),
            res('errors', 'en/errors.json', { title: 'Error {{code}}' }),
          ]),
          inv('fr', [
            res('common', 'fr/common.json', { title: 'Accueil {{user}}' }),
            res('errors', 'fr/errors.json', { title: 'Erreur {{code}}' }),
          ]),
          inv('fr-CA', [
            res('common', 'fr-CA/common.json', { title: 'Accueil {{user}}' }),
            res('errors', 'fr-CA/errors.json', { title: 'Erreur' }),
          ]),
        ],
      }),
    );

    expect(result.keys).toEqual([
      {
        namespace: 'common',
        path: ['title'],
        status: 'compatible',
        resolvedLocale: 'fr-CA',
      },
      {
        namespace: 'errors',
        path: ['title'],
        status: 'shadowed',
        resolvedLocale: 'fr-CA',
        fallbackLocale: 'fr',
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'fallback-shadowed',
      namespace: 'errors',
      path: ['title'],
      variable: 'code',
      locale: 'fr-CA',
      fallbackLocale: 'fr',
    });
  });

  it('reports missing variable without shadowing when no later fallback supplies it', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}} {{role}}' })]),
          inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour {{name}}' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: 'Allo {{name}}' })]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-variable',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
        variable: 'role',
        escaping: 'escaped',
      },
    ]);
    expect(result.keys[0]).toMatchObject({
      status: 'missing-variable',
      resolvedLocale: 'fr-CA',
    });
  });

  it('handles complete absence across the locale chain as missing', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        localeChain: ['fr-CA', 'fr'],
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}}' })]),
          inv('fr', [res('common', 'fr/common.json', {})]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', {})]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      { code: 'missing-key', namespace: 'common', path: ['greeting'] },
    ]);
    expect(result.keys).toEqual([{ namespace: 'common', path: ['greeting'], status: 'missing' }]);
  });

  it('keeps empty-value behavior explicit across all three policies', () => {
    const inventories = [
      inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}}' })]),
      inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour {{name}}' })]),
      inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: '   ' })]),
    ];

    const asPresent = detectI18nextFallbackShadowing(
      base({
        inventories,
        resolution: {
          interpolation: { prefix: '{{', suffix: '}}' },
          emptyValuePolicy: 'treat-as-present',
        },
      }),
    );
    expect(asPresent.diagnostics).toEqual([
      expect.objectContaining({
        code: 'fallback-shadowed',
        locale: 'fr-CA',
        fallbackLocale: 'fr',
        variable: 'name',
      }),
    ]);

    const fallThrough = detectI18nextFallbackShadowing(
      base({
        inventories,
        resolution: {
          interpolation: { prefix: '{{', suffix: '}}' },
          emptyValuePolicy: 'fall-through',
        },
      }),
    );
    expect(fallThrough.diagnostics).toEqual([]);
    expect(fallThrough.keys[0]).toMatchObject({
      status: 'compatible',
      resolvedLocale: 'fr',
    });

    const uncertain = detectI18nextFallbackShadowing(
      base({
        inventories,
        resolution: {
          interpolation: { prefix: '{{', suffix: '}}' },
          emptyValuePolicy: 'uncertain',
        },
      }),
    );
    expect(uncertain.diagnostics).toEqual([
      {
        code: 'uncertain-resolution',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
        reason: 'empty-value-ambiguity',
      },
    ]);
    expect(uncertain.keys[0]).toMatchObject({ status: 'uncertain' });
  });

  it('keeps missing source, incomplete inventory, and unsupported syntax distinct', () => {
    const missingSource = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', {})]),
          inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: 'Allo' })]),
        ],
      }),
    );
    expect(missingSource.diagnostics).toEqual([
      {
        code: 'missing-source-key',
        namespace: 'common',
        path: ['greeting'],
        locale: 'en',
        file: 'en/common.json',
      },
    ]);
    expect(missingSource.keys[0]).toMatchObject({ status: 'missing' });

    const incompleteLocal = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}}' })]),
          inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour {{name}}' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', {}, false)]),
        ],
      }),
    );
    expect(incompleteLocal.diagnostics).toEqual([
      {
        code: 'uncertain-resolution',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
        reason: 'incomplete-locale-inventory',
      },
    ]);
    expect(incompleteLocal.keys[0]).toMatchObject({ status: 'uncertain' });

    const customDelimiters = detectI18nextFallbackShadowing(
      base({
        resolution: {
          interpolation: { prefix: '[[', suffix: ']]' },
          emptyValuePolicy: 'treat-as-present',
        },
      }),
    );
    expect(customDelimiters.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        namespace: 'common',
        path: ['greeting'],
        locale: 'en',
        file: 'locales/en/common.json',
      },
    ]);
    expect(customDelimiters.keys[0]).toMatchObject({ status: 'unsupported' });

    const nestedCall = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}}' })]),
          inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour {{name}}' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: '$t(other)' })]),
        ],
      }),
    );
    expect(nestedCall.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
      },
    ]);
    expect(nestedCall.keys[0]).toMatchObject({ status: 'unsupported' });
  });

  it('distinguishes escaping modes when comparing interpolation variables', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{- name}}' })]),
          inv('fr', [res('common', 'fr/common.json', { greeting: 'Bonjour {{- name}}' })]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: 'Allo {{name}}' })]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'fallback-shadowed',
        locale: 'fr-CA',
        fallbackLocale: 'fr',
        variable: 'name',
        escaping: 'unescaped',
      }),
    ]);
  });

  it('rejects duplicate or cyclic locale chains and missing explicit settings', () => {
    expect(() => detectI18nextFallbackShadowing(base({ localeChain: ['fr', 'fr'] }))).toThrow(
      'duplicate locale in chain',
    );
    expect(() =>
      detectI18nextFallbackShadowing(base({ localeChain: ['fr-CA', 'fr', 'fr-CA'] })),
    ).toThrow('duplicate locale in chain');
    expect(() => detectI18nextFallbackShadowing(base({ localeChain: [] }))).toThrow(
      'invalid locale chain',
    );
    expect(() =>
      detectI18nextFallbackShadowing(
        base({
          resolution: {
            interpolation: { prefix: '{{', suffix: '}}' },
          } as unknown as I18nextFallbackShadowingInput['resolution'],
        }),
      ),
    ).toThrow('invalid input');
    expect(() =>
      detectI18nextFallbackShadowing(
        base({
          localeChain: Array.from(
            { length: I18NEXT_FALLBACK_SHADOWING_LIMITS.maxLocales + 1 },
            (_, i) => `l-${i}`,
          ),
        }),
      ),
    ).toThrow('resource limit');
  });

  it('marks shadowing uncertain when the later fallback cannot be verified', () => {
    const result = detectI18nextFallbackShadowing(
      base({
        inventories: [
          inv('en', [res('common', 'en/common.json', { greeting: 'Hello {{name}} {{role}}' })]),
          inv('fr', [res('common', 'fr/common.json', {}, false)]),
          inv('fr-CA', [res('common', 'fr-CA/common.json', { greeting: 'Allo {{name}}' })]),
        ],
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'uncertain-resolution',
        namespace: 'common',
        path: ['greeting'],
        locale: 'fr-CA',
        file: 'fr-CA/common.json',
        fallbackLocale: 'fr',
        fallbackFile: 'fr/common.json',
        reason: 'incomplete-fallback-inventory',
      },
    ]);
    expect(result.keys[0]).toMatchObject({
      status: 'uncertain',
      resolvedLocale: 'fr-CA',
    });
  });

  it('produces identical output regardless of inventory or key input order', () => {
    const a = detectI18nextFallbackShadowing(
      base({
        namespaces: ['b', 'a'],
        requiredKeysByNamespace: {
          b: [['z'], ['a']],
          a: [['k']],
        },
        inventories: [
          inv('en', [
            res('b', 'en/b.json', { z: '{{x}}', a: '{{y}}' }),
            res('a', 'en/a.json', { k: 'ok' }),
          ]),
          inv('fr', [
            res('a', 'fr/a.json', { k: 'ok' }),
            res('b', 'fr/b.json', { a: '{{y}}', z: '{{x}}' }),
          ]),
          inv('fr-CA', [
            res('b', 'fr-CA/b.json', { z: 'no', a: '{{y}}' }),
            res('a', 'fr-CA/a.json', { k: 'ok' }),
          ]),
        ],
      }),
    );
    const b = detectI18nextFallbackShadowing(
      base({
        namespaces: ['a', 'b'],
        requiredKeysByNamespace: {
          a: [['k']],
          b: [['a'], ['z']],
        },
        inventories: [
          inv('fr-CA', [
            res('a', 'fr-CA/a.json', { k: 'ok' }),
            res('b', 'fr-CA/b.json', { a: '{{y}}', z: 'no' }),
          ]),
          inv('en', [
            res('a', 'en/a.json', { k: 'ok' }),
            res('b', 'en/b.json', { a: '{{y}}', z: '{{x}}' }),
          ]),
          inv('fr', [
            res('b', 'fr/b.json', { z: '{{x}}', a: '{{y}}' }),
            res('a', 'fr/a.json', { k: 'ok' }),
          ]),
        ],
      }),
    );

    expect(a).toEqual(b);
  });
});
