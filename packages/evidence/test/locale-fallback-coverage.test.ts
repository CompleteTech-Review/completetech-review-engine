import { describe, expect, it } from 'vitest';
import { checkLocaleFallbackCoverage } from '../src/locale-fallback-coverage.js';

const base = () => ({
  locales: [
    { locale: 'fr-CA', tree: { menu: {}, 'menu.title': 'Titre' }, complete: true },
    { locale: 'fr', tree: { menu: {} }, complete: true },
    {
      locale: 'en',
      tree: { menu: { title: 'Hello {{name}}' }, 'menu.title': 'Literal' },
      complete: true,
    },
  ],
  requiredKeys: [['menu', 'title'], ['menu.title']],
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('locale fallback coverage', () => {
  it('keeps nested and dotted keys distinct and reports primary hits', () => {
    const result = checkLocaleFallbackCoverage({
      ...base(),
      locales: [
        { locale: 'fr-CA', tree: { menu: { title: 'Titre' } }, complete: true },
        ...base().locales.slice(1),
      ],
    });
    expect(result.resolutions).toEqual([
      { path: ['menu', 'title'], status: 'primary-hit', supplyingLocale: 'fr-CA' },
      { path: ['menu.title'], status: 'fallback-hit', supplyingLocale: 'en' },
    ]);
    expect(result.diagnostics).toEqual([
      { code: 'fallback-only-key', path: ['menu.title'], supplyingLocale: 'en' },
    ]);
    expect(JSON.stringify(result)).not.toContain('Literal');
  });

  it('identifies the first proven supplier after multiple complete misses', () => {
    const result = checkLocaleFallbackCoverage({ ...base(), requiredKeys: [['menu', 'title']] });
    expect(result.resolutions).toEqual([
      { path: ['menu', 'title'], status: 'fallback-hit', supplyingLocale: 'en' },
    ]);
  });

  it('reports missing keys only when every resource is complete', () => {
    const missing = checkLocaleFallbackCoverage({
      ...base(),
      requiredKeys: [['absent']],
      locales: base().locales.map((resource) => ({ ...resource, tree: {}, complete: true })),
    });
    expect(missing.resolutions[0]?.status).toBe('missing');
    expect(missing.diagnostics).toEqual([{ code: 'missing-key', path: ['absent'] }]);
  });

  it('keeps uncertainty when an incomplete higher-priority resource could supply the key', () => {
    const result = checkLocaleFallbackCoverage({
      ...base(),
      requiredKeys: [['menu', 'title']],
      locales: [
        { locale: 'fr-CA', tree: {}, complete: false },
        { locale: 'en', tree: { menu: { title: 'Hello' } }, complete: true },
      ],
    });
    expect(result.resolutions).toEqual([{ path: ['menu', 'title'], status: 'unknown' }]);
    expect(result.diagnostics).toEqual([{ code: 'unknown-key', path: ['menu', 'title'] }]);
  });

  it('reports interpolation mismatches between fallback suppliers without returning text', () => {
    const result = checkLocaleFallbackCoverage({
      ...base(),
      requiredKeys: [['greeting']],
      locales: [
        { locale: 'fr-CA', tree: {}, complete: true },
        { locale: 'fr', tree: { greeting: 'Bonjour {{name}}' }, complete: true },
        { locale: 'en', tree: { greeting: 'Hello {{user}}' }, complete: true },
      ],
    });
    expect(result.diagnostics).toContainEqual({
      code: 'missing-variable',
      path: ['greeting'],
      locale: 'en',
      supplyingLocale: 'fr',
      variable: 'name',
      escaping: 'escaped',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'added-variable',
      path: ['greeting'],
      locale: 'en',
      supplyingLocale: 'fr',
      variable: 'user',
      escaping: 'escaped',
    });
    expect(JSON.stringify(result)).not.toContain('Bonjour');
  });

  it('rejects repeated locale identities and malformed paths', () => {
    expect(() =>
      checkLocaleFallbackCoverage({
        ...base(),
        locales: [base().locales[0]!, base().locales[0]!],
      }),
    ).toThrow('invalid locale chain');
    expect(() => checkLocaleFallbackCoverage({ ...base(), requiredKeys: [[]] })).toThrow();
  });
});
