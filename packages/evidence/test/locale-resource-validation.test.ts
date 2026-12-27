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

  it.each([
    { source: 'hello', target: { nested: 'bonjour' } },
    { source: { nested: 'hello' }, target: 'bonjour' },
    { source: {}, target: {} },
  ])('reports object values as unsupported for $source and $target', ({ source, target }) => {
    for (const complete of [true, false]) {
      const result = compareLocaleResources({
        ...base(),
        source: { k: source },
        target: { k: target },
        sourceComplete: complete,
        targetComplete: complete,
        requiredKeys: [['k']],
      });
      expect(result.diagnostics).toEqual([{ code: 'unsupported-syntax', path: ['k'] }]);
    }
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

  it('rejects whitespace before the unescape prefix', () => {
    const input = {
      ...base(),
      source: { k: '{{- html}}' },
      target: { k: '{{ - html}}' },
      requiredKeys: [['k']],
    };
    expect(compareLocaleResources(input).diagnostics).toEqual([
      { code: 'unsupported-syntax', path: ['k'] },
    ]);
  });

  it('rejects line terminators inside placeholders but permits them outside', () => {
    for (const newline of ['\n', '\r', '\u2028', '\u2029']) {
      for (const prefix of ['', '- ']) {
        const valid = `{{${prefix}name}}`;
        for (const invalid of [`{{${newline}${prefix}name}}`, `{{${prefix}name${newline}}`]) {
          for (const [source, target] of [
            [invalid, valid],
            [valid, invalid],
          ] as const) {
            expect(
              compareLocaleResources({
                ...base(),
                source: { k: source },
                target: { k: target },
                requiredKeys: [['k']],
              }).diagnostics,
            ).toEqual([{ code: 'unsupported-syntax', path: ['k'] }]);
          }
        }
        expect(
          compareLocaleResources({
            ...base(),
            source: { k: valid },
            target: { k: `${newline}${valid}${newline}` },
            requiredKeys: [['k']],
          }).diagnostics,
        ).toEqual([]);
      }
    }
  });

  it('counts distinct variable and escaping pairs regardless of repeat position', () => {
    const variables = Array.from({ length: 5000 }, (_, i) => `{{v${i}}}`).join('');
    for (const target of [`{{v0}}${variables}`, `${variables}{{v0}}`]) {
      expect(
        compareLocaleResources({
          ...base(),
          source: { k: variables },
          target: { k: target },
          requiredKeys: [['k']],
        }).diagnostics,
      ).toEqual([]);
    }
    const excess = `${variables}{{- v0}}`;
    expect(
      compareLocaleResources({
        ...base(),
        source: { k: excess },
        target: { k: variables },
        requiredKeys: [['k']],
      }).diagnostics[0]?.code,
    ).toBe('unsupported-syntax');
  });

  it('enforces the diagnostic limit across variable, key and syntax codes', () => {
    const variables = Array.from({ length: 5000 }, (_, i) => `{{v${i}}}`).join('');
    const source = { a: variables, b: variables, c: variables, d: variables, e: 'plain' };
    const target = { a: '', b: '', c: '', d: '' };
    const input = { ...base(), source, target, requiredKeys: [['a'], ['b'], ['c'], ['d'], ['e']] };
    expect(
      compareLocaleResources({ ...input, requiredKeys: input.requiredKeys.slice(0, 4) })
        .diagnostics,
    ).toHaveLength(20000);
    for (const rest of [
      {},
      { targetComplete: false },
      { source: { ...source, e: '{{broken' }, target: { ...target, e: 'plain' } },
      {
        source: { a: variables, b: variables, c: variables, d: variables },
        target: { ...target, e: 'plain' },
      },
    ]) {
      const variant = { ...input, ...rest };
      expect(() => compareLocaleResources(variant)).toThrow('resource limit');
    }
  });

  it('rejects sparse paths before looking up property names', () => {
    expect(() =>
      compareLocaleResources({
        ...base(),
        source: { undefined: 'x' },
        target: {},
        requiredKeys: [new Array<string>(1)],
      }),
    ).toThrow('invalid path');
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
