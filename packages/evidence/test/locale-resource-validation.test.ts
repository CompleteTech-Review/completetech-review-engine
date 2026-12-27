import { describe, expect, it } from 'vitest';
import { compareLocaleResources } from '../src/locale-resource-validation.js';

const base = () => ({
  file: 'locales/fr.json',
  source: { menu: { title: 'Hello {{name}} and {{- html}}' }, 'menu.title': 'literal {{x}}' },
  target: {
    menu: { title: 'Bonjour {{- html}} et {{name}} {{name}}' },
    'menu.title': 'texte {{x}}',
  },
  requiredKeys: [['menu', 'title'], ['menu.title']],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('locale resource comparison', () => {
  it('compares exact paths, ignores order and repetition, and does not return bodies', () => {
    const result = compareLocaleResources(base());
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('Bonjour');
    expect(result).toMatchObject({ file: 'locales/fr.json', validatorVersion: '1.0.0' });
  });

  it('reports missing required paths only with complete inventories', () => {
    const input = { ...base(), target: {}, requiredKeys: [['menu.title'], ['menu', 'title']] };
    expect(compareLocaleResources(input).diagnostics.map((d) => d.code)).toEqual([
      'missing-key',
      'missing-key',
    ]);
    expect(
      compareLocaleResources({ ...input, targetComplete: false }).diagnostics.map((d) => d.code),
    ).toEqual(['unknown-key', 'unknown-key']);
    expect(
      compareLocaleResources({ ...input, source: {}, sourceComplete: false }).diagnostics.every(
        (d) => d.code === 'unknown-key',
      ),
    ).toBe(true);
  });

  it('detects missing, added, renamed and differently escaped variables with Unicode', () => {
    const result = compareLocaleResources({
      ...base(),
      source: { k: '{{名字}} {{- html}} {{old}}' },
      target: { k: '{{名字}} {{html}} {{new}}' },
      requiredKeys: [['k']],
    });
    expect(result.diagnostics).toMatchObject([
      { code: 'missing-variable', variable: 'html', escaping: 'unescaped' },
      { code: 'missing-variable', variable: 'old', escaping: 'escaped' },
      { code: 'added-variable', variable: 'html', escaping: 'escaped' },
      { code: 'added-variable', variable: 'new', escaping: 'escaped' },
    ]);
  });

  it('returns unsupported rather than guessed mismatches for unsupported syntax or delimiters', () => {
    for (const input of [
      { ...base(), interpolation: { prefix: '[[', suffix: ']]' } },
      {
        ...base(),
        source: { k: '{{name, uppercase}}' },
        target: { k: '{{other}}' },
        requiredKeys: [['k']],
      },
      { ...base(), source: { k: '{{name' }, target: { k: 'plain' }, requiredKeys: [['k']] },
      { ...base(), source: { k: '$t(other)' }, target: { k: 'plain' }, requiredKeys: [['k']] },
    ])
      expect(
        compareLocaleResources(input).diagnostics.every((d) => d.code === 'unsupported-syntax'),
      ).toBe(true);
  });

  it('refuses malformed or unbounded inputs and does not mutate input', () => {
    const input = base();
    const copy = structuredClone(input);
    compareLocaleResources(input);
    expect(input).toEqual(copy);
    expect(() => compareLocaleResources({ ...input, file: '' })).toThrow();
    expect(() => compareLocaleResources({ ...input, requiredKeys: [[]] })).toThrow();
    expect(() => compareLocaleResources({ ...input, source: { k: ['x'] } })).toThrow();
    expect(() =>
      compareLocaleResources({ ...input, source: { k: 'x'.repeat(100_001) } }),
    ).toThrow();
  });
});
