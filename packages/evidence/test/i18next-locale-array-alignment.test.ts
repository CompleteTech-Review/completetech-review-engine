import { describe, expect, it } from 'vitest';
import {
  compareI18nextLocaleArrayAlignment,
  I18NEXT_LOCALE_ARRAY_ALIGNMENT_VERSION,
} from '../src/i18next-locale-array-alignment.js';

const base = () => ({
  file: 'locales/fr/common.json',
  locale: 'fr',
  keyPath: ['messages'],
  source: ['Hello {{first}}', 'Goodbye {{second}}'],
  target: ['Bonjour {{first}}', 'Au revoir {{second}}'],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('i18next locale array alignment', () => {
  it('accepts translated prose, repeated entries, and matching placeholders', () => {
    const result = compareI18nextLocaleArrayAlignment({
      ...base(),
      source: ['{{name}} says hello', '{{name}} says hello'],
      target: ['Bonjour {{name}}', '{{name}} dit bonjour'],
    });
    expect(result).toMatchObject({
      file: 'locales/fr/common.json',
      validatorVersion: I18NEXT_LOCALE_ARRAY_ALIGNMENT_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('catches variables exchanged between positions even when aggregate variables match', () => {
    const result = compareI18nextLocaleArrayAlignment({
      ...base(),
      target: ['Bonjour {{second}}', 'Au revoir {{first}}'],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-variable',
        locale: 'fr',
        keyPath: ['messages'],
        index: 0,
        variable: 'first',
        escaping: 'escaped',
      },
      {
        code: 'added-variable',
        locale: 'fr',
        keyPath: ['messages'],
        index: 0,
        variable: 'second',
        escaping: 'escaped',
      },
      {
        code: 'missing-variable',
        locale: 'fr',
        keyPath: ['messages'],
        index: 1,
        variable: 'second',
        escaping: 'escaped',
      },
      {
        code: 'added-variable',
        locale: 'fr',
        keyPath: ['messages'],
        index: 1,
        variable: 'first',
        escaping: 'escaped',
      },
    ]);
  });

  it('reports missing, extra, and uncertain entries using completeness flags', () => {
    expect(
      compareI18nextLocaleArrayAlignment({
        ...base(),
        source: ['One'],
        target: ['Un', 'Deux'],
      }).diagnostics,
    ).toEqual([{ code: 'extra-entry', locale: 'fr', keyPath: ['messages'], index: 1 }]);
    expect(
      compareI18nextLocaleArrayAlignment({
        ...base(),
        source: ['One', 'Two'],
        target: ['Un'],
      }).diagnostics,
    ).toEqual([{ code: 'missing-entry', locale: 'fr', keyPath: ['messages'], index: 1 }]);
    const partial = compareI18nextLocaleArrayAlignment({
      ...base(),
      source: ['One', 'Two'],
      target: ['Un'],
      targetComplete: false,
    });
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics[0]).toMatchObject({ code: 'unknown-entry', index: 1 });
    const incompleteSource = compareI18nextLocaleArrayAlignment({
      ...base(),
      source: ['One'],
      target: ['Un', 'Deux'],
      sourceComplete: false,
    });
    expect(incompleteSource.diagnostics[0]).toMatchObject({ code: 'unknown-entry', index: 1 });
  });

  it('reports unsupported interpolation syntax at the affected position', () => {
    const result = compareI18nextLocaleArrayAlignment({
      ...base(),
      source: ['Hi {{name, upper}}'],
      target: ['Salut {{name}}'],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'unsupported-syntax', locale: 'fr', keyPath: ['messages'], index: 0 },
    ]);
  });

  it('rejects malformed, sparse, and oversized inputs without mutation', () => {
    const input = base();
    const before = structuredClone(input);
    compareI18nextLocaleArrayAlignment(input);
    expect(input).toEqual(before);
    expect(() =>
      compareI18nextLocaleArrayAlignment({ ...input, source: ['ok', 3] as never }),
    ).toThrow();
    expect(() => compareI18nextLocaleArrayAlignment({ ...input, target: new Array(1) })).toThrow();
    expect(() => compareI18nextLocaleArrayAlignment({ ...input, keyPath: new Array(1) })).toThrow();
    expect(() =>
      compareI18nextLocaleArrayAlignment({ ...input, source: ['x'.repeat(100_001)] }),
    ).toThrow('resource limit');
  });
});
