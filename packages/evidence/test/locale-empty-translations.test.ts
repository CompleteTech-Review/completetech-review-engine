import { describe, expect, it } from 'vitest';
import {
  detectEmptyLocaleTranslations,
  LOCALE_EMPTY_TRANSLATIONS_VERSION,
} from '../src/locale-empty-translations.js';

const input = () => ({
  namespaces: ['common', 'billing'],
  requiredKeysByNamespace: {
    common: [
      ['title'],
      ['menu', 'title'],
      ['menu.title'],
      ['placeholder'],
      ['blankSource'],
      ['cjk'],
    ],
    billing: [['title']],
  },
  sourceResources: [
    {
      namespace: 'common',
      file: 'en/common.json',
      complete: true,
      tree: {
        title: 'Welcome',
        menu: { title: 'Menu' },
        'menu.title': 'Literal',
        placeholder: 'Optional',
        blankSource: '  \n',
        cjk: '你好',
      },
    },
    { namespace: 'billing', file: 'en/billing.json', complete: true, tree: { title: 'Invoice' } },
  ],
  targetResources: [
    {
      namespace: 'common',
      file: 'fr/common.json',
      complete: true,
      tree: {
        title: ' \t ',
        menu: { title: '' },
        'menu.title': 'Texte',
        placeholder: '',
        blankSource: '',
        cjk: '　',
      },
    },
    { namespace: 'billing', file: 'fr/billing.json', complete: true, tree: { title: '' } },
  ],
  exemptions: [{ namespace: 'common', path: ['placeholder'] }],
});

describe('empty locale translations', () => {
  it('detects empty targets for nonblank sources by exact namespace and path without bodies', () => {
    const result = detectEmptyLocaleTranslations(input());
    expect(result.validatorVersion).toBe(LOCALE_EMPTY_TRANSLATIONS_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'empty-translation',
        namespace: 'common',
        sourceFile: 'en/common.json',
        targetFile: 'fr/common.json',
        path: ['cjk'],
      },
      {
        code: 'empty-translation',
        namespace: 'common',
        sourceFile: 'en/common.json',
        targetFile: 'fr/common.json',
        path: ['menu', 'title'],
      },
      {
        code: 'empty-translation',
        namespace: 'common',
        sourceFile: 'en/common.json',
        targetFile: 'fr/common.json',
        path: ['title'],
      },
      {
        code: 'empty-translation',
        namespace: 'billing',
        sourceFile: 'en/billing.json',
        targetFile: 'fr/billing.json',
        path: ['title'],
      },
    ]);
    expect(result.coverage).toEqual([
      { namespace: 'common', path: ['blankSource'], status: 'checked' },
      { namespace: 'common', path: ['cjk'], status: 'checked' },
      { namespace: 'common', path: ['menu', 'title'], status: 'checked' },
      { namespace: 'common', path: ['menu.title'], status: 'checked' },
      { namespace: 'common', path: ['placeholder'], status: 'exempt' },
      { namespace: 'common', path: ['title'], status: 'checked' },
      { namespace: 'billing', path: ['title'], status: 'checked' },
    ]);
    expect(JSON.stringify(result)).not.toContain('Welcome');
    expect(JSON.stringify(result)).not.toContain('Invoice');
  });

  it('keeps partial or unavailable comparisons unknown and leaves complete absent keys to other checks', () => {
    const value = input();
    value.targetResources[0]!.complete = false;
    value.targetResources[0]!.tree = { title: '' };
    value.sourceResources[0]!.complete = false;
    value.sourceResources[0]!.tree = { title: 'Welcome' };
    const result = detectEmptyLocaleTranslations({ ...value, exemptions: [] });
    expect(result.diagnostics).toEqual([
      {
        code: 'empty-translation',
        namespace: 'common',
        sourceFile: 'en/common.json',
        targetFile: 'fr/common.json',
        path: ['title'],
      },
      {
        code: 'empty-translation',
        namespace: 'billing',
        sourceFile: 'en/billing.json',
        targetFile: 'fr/billing.json',
        path: ['title'],
      },
    ]);
    expect(result.coverage.filter((item) => item.status === 'unknown')).toEqual([
      { namespace: 'common', path: ['blankSource'], status: 'unknown' },
      { namespace: 'common', path: ['cjk'], status: 'unknown' },
      { namespace: 'common', path: ['menu', 'title'], status: 'unknown' },
      { namespace: 'common', path: ['menu.title'], status: 'unknown' },
      { namespace: 'common', path: ['placeholder'], status: 'unknown' },
    ]);
  });

  it('rejects duplicate namespaces and bounds paths and resources', () => {
    expect(() =>
      detectEmptyLocaleTranslations({ ...input(), namespaces: ['common', 'common'] }),
    ).toThrow('duplicate namespace');
    expect(() =>
      detectEmptyLocaleTranslations({
        ...input(),
        requiredKeysByNamespace: { common: [[...Array(33).fill('x')]], billing: [['title']] },
      }),
    ).toThrow('invalid path');
  });
});
