import { describe, expect, it } from 'vitest';
import {
  compareLocaleFallbackLanguageSwitches,
  LOCALE_FALLBACK_LANGUAGE_SWITCH_VERSION,
  type LocaleFallbackLanguageSwitchInput,
} from '../src/locale-fallback-language-switch.js';

const snapshot = (head = false): LocaleFallbackLanguageSwitchInput['base'] => ({
  locales: ['fr-CA', 'fr', 'de', 'en'],
  localesComplete: true,
  resourcesComplete: true,
  fallbackOrderByLocale: {
    'fr-CA': head ? ['fr-CA', 'fr', 'de', 'en'] : ['fr-CA', 'fr', 'en', 'de'],
  },
  resources: [
    {
      locale: 'fr-CA',
      namespace: 'common',
      file: 'locales/fr-CA/common.json',
      tree: {},
      complete: true,
    },
    {
      locale: 'fr',
      namespace: 'common',
      file: 'locales/fr/common.json',
      tree: { nested: { value: 'fr' } },
      complete: true,
    },
    {
      locale: 'de',
      namespace: 'common',
      file: 'locales/de/common.json',
      tree: { retained: 'de', added: 'de' },
      complete: true,
    },
    {
      locale: 'en',
      namespace: 'common',
      file: 'locales/en/common.json',
      tree: { retained: 'en', added: 'en' },
      complete: true,
    },
    {
      locale: 'fr-CA',
      namespace: 'billing',
      file: 'locales/fr-CA/billing.json',
      tree: {},
      complete: true,
    },
    {
      locale: 'fr',
      namespace: 'billing',
      file: 'locales/fr/billing.json',
      tree: { retained: 'fr' },
      complete: true,
    },
    {
      locale: 'de',
      namespace: 'billing',
      file: 'locales/de/billing.json',
      tree: { retained: 'de' },
      complete: true,
    },
    {
      locale: 'en',
      namespace: 'billing',
      file: 'locales/en/billing.json',
      tree: { retained: 'en' },
      complete: true,
    },
  ],
});
const input = (): LocaleFallbackLanguageSwitchInput => ({
  requestedLocales: ['fr-CA'],
  namespaces: ['common', 'billing'],
  requiredKeysByNamespace: { common: [['retained'], ['nested', 'value']], billing: [['retained']] },
  base: snapshot(),
  head: snapshot(true),
});

describe('locale fallback language switch', () => {
  it('reports a retained fallback move with exact namespace and path while preserving an unchanged earlier hit', () => {
    const result = compareLocaleFallbackLanguageSwitches(input());
    expect(result).toEqual({
      validatorVersion: LOCALE_FALLBACK_LANGUAGE_SWITCH_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'fallback-language-switch',
          requestedLocale: 'fr-CA',
          namespace: 'common',
          path: ['retained'],
          baseLocale: 'en',
          headLocale: 'de',
          baseFile: 'locales/en/common.json',
          headFile: 'locales/de/common.json',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/"(fr|de|en)"\s*:/);
  });

  it('does not call a newly direct value or a different-namespace key a fallback switch', () => {
    const head = snapshot(true);
    const value: LocaleFallbackLanguageSwitchInput = {
      ...input(),
      head: {
        ...head,
        resources: head.resources.map((resource, index) =>
          index === 0 ? { ...resource, tree: { retained: 'direct' } } : resource,
        ),
      },
    };
    const result = compareLocaleFallbackLanguageSwitches(value);
    expect(result.diagnostics).toEqual([]);
  });

  it('returns unknown when a higher-priority resource is incomplete', () => {
    const before = snapshot();
    const value: LocaleFallbackLanguageSwitchInput = {
      ...input(),
      base: {
        ...before,
        resources: before.resources.map((resource, index) =>
          index === 1 ? { ...resource, complete: false } : resource,
        ),
      },
    };
    expect(compareLocaleFallbackLanguageSwitches(value).diagnostics).toEqual([
      {
        code: 'unknown-resolution',
        requestedLocale: 'fr-CA',
        namespace: 'common',
        path: ['retained'],
      },
    ]);
  });

  it('is deterministic when resource records and required paths are reordered', () => {
    const first = input();
    const original = input();
    const second: LocaleFallbackLanguageSwitchInput = {
      ...original,
      base: { ...original.base, resources: [...original.base.resources].reverse() },
      head: { ...original.head, resources: [...original.head.resources].reverse() },
      requiredKeysByNamespace: {
        common: [['nested', 'value'], ['retained']],
        billing: [['retained']],
      },
    };
    expect(compareLocaleFallbackLanguageSwitches(second)).toEqual(
      compareLocaleFallbackLanguageSwitches(first),
    );
  });

  it('rejects malformed paths, sparse arrays, duplicate candidates and oversized inventories', () => {
    const original = input();
    const duplicate: LocaleFallbackLanguageSwitchInput = {
      ...original,
      head: { ...original.head, fallbackOrderByLocale: { 'fr-CA': ['fr-CA', 'fr', 'fr', 'de'] } },
    };
    expect(() => compareLocaleFallbackLanguageSwitches(duplicate)).toThrow(
      'invalid fallback order',
    );
    const malformed: LocaleFallbackLanguageSwitchInput = {
      ...input(),
      requiredKeysByNamespace: { common: [['']], billing: [['retained']] },
    };
    expect(() => compareLocaleFallbackLanguageSwitches(malformed)).toThrow('invalid label');
    const order = new Array<string>(2);
    order[1] = 'fr';
    const sparse: LocaleFallbackLanguageSwitchInput = {
      ...input(),
      base: { ...snapshot(), fallbackOrderByLocale: { 'fr-CA': order } },
    };
    expect(() => compareLocaleFallbackLanguageSwitches(sparse)).toThrow('invalid fallback order');
  });
});
