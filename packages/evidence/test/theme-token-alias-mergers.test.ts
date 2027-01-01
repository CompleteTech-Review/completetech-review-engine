import { describe, expect, it } from 'vitest';
import {
  compareThemeTokenAliasMergers,
  THEME_TOKEN_ALIAS_MERGERS_VERSION,
  type ThemeTokenAliasMergersInput,
  type ThemeTokenAliasMergerToken,
} from '../src/theme-token-alias-mergers.js';

const tok = (
  key: string,
  line: number,
  options: { alias?: string; value?: string; file?: string } = {},
): ThemeTokenAliasMergerToken => ({
  key,
  file: options.file ?? 'tokens.json',
  line,
  ...(options.alias !== undefined ? { alias: options.alias } : {}),
  ...(options.value !== undefined ? { value: options.value } : {}),
});

const theme = (
  name: string,
  tokens: readonly ThemeTokenAliasMergerToken[],
  complete = true,
  file = `${name}.tokens.json`,
) => ({ name, file, complete, tokens });

describe('theme token alias mergers', () => {
  it('detects a redirected intermediate alias affecting multiple consumers with source references', () => {
    const input: ThemeTokenAliasMergersInput = {
      before: {
        themes: [
          theme('light', [
            tok('brand', 1, { value: '#0055ff', file: 'base.json' }),
            tok('accent', 2, { value: '#00aa55', file: 'base.json' }),
            tok('mid', 3, { alias: 'brand', file: 'mid.json' }),
            tok('button', 4, { alias: 'mid', file: 'components.json' }),
            tok('link', 5, { alias: 'mid', file: 'components.json' }),
            tok('badge', 6, { alias: 'accent', file: 'components.json' }),
          ]),
          theme('dark', [
            tok('brand', 1, { value: '#3377ff' }),
            tok('accent', 2, { value: '#33cc77' }),
            tok('button', 3, { alias: 'brand' }),
            tok('badge', 4, { alias: 'accent' }),
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            tok('brand', 1, { value: '#0055ff', file: 'base.json' }),
            tok('accent', 10, { value: '#00aa55', file: 'base-v2.json' }),
            tok('mid', 11, { alias: 'accent', file: 'mid-v2.json' }),
            tok('button', 12, { alias: 'mid', file: 'components-v2.json' }),
            tok('link', 13, { alias: 'mid', file: 'components-v2.json' }),
            tok('badge', 14, { alias: 'accent', file: 'components-v2.json' }),
          ]),
          theme('dark', [
            tok('brand', 1, { value: '#3377ff' }),
            tok('accent', 2, { value: '#33cc77' }),
            tok('button', 3, { alias: 'brand' }),
            tok('badge', 4, { alias: 'accent' }),
          ]),
        ],
      },
    };

    const result = compareThemeTokenAliasMergers(input);
    expect(result.comparatorVersion).toBe(THEME_TOKEN_ALIAS_MERGERS_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.visualTestingClaimed).toBe(false);
    expect(result.skippedThemes).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'alias-targets-merged',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: 'light',
        beforeThemeFile: 'light.tokens.json',
        afterThemeFile: 'light.tokens.json',
        afterTerminalKey: 'accent',
        afterTerminalSource: { file: 'base-v2.json', line: 10 },
        partitions: [
          {
            beforeTerminalKey: 'accent',
            beforeTerminalSource: { file: 'base.json', line: 2 },
            members: [
              {
                key: 'accent',
                beforeSource: { file: 'base.json', line: 2 },
                afterSource: { file: 'base-v2.json', line: 10 },
              },
              {
                key: 'badge',
                beforeSource: { file: 'components.json', line: 6 },
                afterSource: { file: 'components-v2.json', line: 14 },
              },
            ],
          },
          {
            beforeTerminalKey: 'brand',
            beforeTerminalSource: { file: 'base.json', line: 1 },
            members: [
              {
                key: 'button',
                beforeSource: { file: 'components.json', line: 4 },
                afterSource: { file: 'components-v2.json', line: 12 },
              },
              {
                key: 'link',
                beforeSource: { file: 'components.json', line: 5 },
                afterSource: { file: 'components-v2.json', line: 13 },
              },
              {
                key: 'mid',
                beforeSource: { file: 'mid.json', line: 3 },
                afterSource: { file: 'mid-v2.json', line: 11 },
              },
            ],
          },
        ],
      },
    ]);
  });

  it('ignores existing shared groups, new aliases, and equal literal values at distinct targets', () => {
    const result = compareThemeTokenAliasMergers({
      before: {
        themes: [
          theme('light', [
            tok('shared', 1, { value: '#112233' }),
            tok('a', 3, { alias: 'shared' }),
            tok('b', 4, { alias: 'shared' }),
            tok('c', 5, { value: '#ffffff' }),
            tok('d', 6, { value: '#ffffff' }),
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            tok('shared', 1, { value: '#112233' }),
            tok('shared-new', 2, { value: '#112233' }),
            // Existing shared group moved together to a new terminal.
            tok('a', 3, { alias: 'shared-new' }),
            tok('b', 4, { alias: 'shared-new' }),
            // Distinct terminals with equal literal values.
            tok('c', 5, { value: '#ffffff' }),
            tok('d', 6, { value: '#ffffff' }),
            // Newly added alias pointing at the same terminal as `c`.
            tok('brand-new', 7, { alias: 'c' }),
          ]),
        ],
      },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.skippedThemes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('reports cycles and missing targets as unresolved without treating them as mergers', () => {
    const result = compareThemeTokenAliasMergers({
      before: {
        themes: [
          theme('light', [
            tok('terminal', 1, { value: '#000000' }),
            tok('a', 2, { value: '#111111' }),
            tok('b', 3, { alias: 'terminal' }),
            tok('loop1', 4, { alias: 'loop2' }),
            tok('loop2', 5, { alias: 'loop1' }),
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            tok('terminal', 1, { value: '#000000' }),
            tok('a', 2, { alias: 'missing-target' }),
            tok('b', 3, { alias: 'terminal' }),
            tok('loop1', 4, { alias: 'loop2' }),
            tok('loop2', 5, { alias: 'loop1' }),
          ]),
        ],
      },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        theme: 'light',
        side: 'after',
        key: 'a',
        source: { file: 'tokens.json', line: 2 },
        reason: 'missing-reference',
        reference: 'missing-target',
      },
      {
        theme: 'light',
        side: 'after',
        key: 'loop1',
        source: { file: 'tokens.json', line: 4 },
        reason: 'alias-cycle',
        reference: 'loop1',
      },
      {
        theme: 'light',
        side: 'after',
        key: 'loop2',
        source: { file: 'tokens.json', line: 5 },
        reason: 'alias-cycle',
        reference: 'loop1',
      },
      {
        theme: 'light',
        side: 'before',
        key: 'loop1',
        source: { file: 'tokens.json', line: 4 },
        reason: 'alias-cycle',
        reference: 'loop1',
      },
      {
        theme: 'light',
        side: 'before',
        key: 'loop2',
        source: { file: 'tokens.json', line: 5 },
        reason: 'alias-cycle',
        reference: 'loop1',
      },
    ]);
  });

  it('respects theme boundaries and produces identical output for reordered inputs', () => {
    const beforeThemes = [
      theme('alpha', [
        tok('t1', 1, { value: '#111111' }),
        tok('t2', 2, { value: '#222222' }),
        tok('x', 3, { alias: 't1' }),
        tok('y', 4, { alias: 't2' }),
      ]),
      theme('beta', [
        tok('t1', 1, { value: '#111111' }),
        tok('t2', 2, { value: '#222222' }),
        tok('x', 3, { alias: 't1' }),
        tok('y', 4, { alias: 't2' }),
      ]),
    ];
    const afterThemes = [
      theme('alpha', [
        tok('t1', 1, { value: '#111111' }),
        tok('t2', 2, { value: '#222222' }),
        tok('x', 3, { alias: 't1' }),
        tok('y', 4, { alias: 't1' }),
      ]),
      theme('beta', [
        tok('t1', 1, { value: '#111111' }),
        tok('t2', 2, { value: '#222222' }),
        tok('x', 3, { alias: 't1' }),
        tok('y', 4, { alias: 't2' }),
      ]),
    ];

    const first = compareThemeTokenAliasMergers({
      before: { themes: beforeThemes },
      after: { themes: afterThemes },
    });
    const reordered = compareThemeTokenAliasMergers({
      before: {
        themes: [...beforeThemes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
      after: {
        themes: [...afterThemes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
    });

    expect(reordered).toEqual(first);
    expect(first.diagnostics).toHaveLength(1);
    expect(first.diagnostics[0]!.theme).toBe('alpha');
    expect(first.diagnostics[0]!.partitions.map((p) => p.beforeTerminalKey)).toEqual(['t1', 't2']);
  });

  it('skips missing and incomplete themes without emitting diagnostics', () => {
    const result = compareThemeTokenAliasMergers({
      before: {
        themes: [
          theme('incomplete-before', [tok('a', 1), tok('b', 2)], false),
          theme('incomplete-after', [tok('a', 1), tok('b', 2)], true),
          theme('only-before', [tok('a', 1)], true),
        ],
      },
      after: {
        themes: [
          theme('incomplete-before', [tok('a', 1), tok('b', 2, { alias: 'a' })], true),
          theme('incomplete-after', [tok('a', 1), tok('b', 2, { alias: 'a' })], false),
          theme('only-after', [tok('a', 1)], true),
        ],
      },
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.skippedThemes).toEqual([
      { theme: 'incomplete-after', reason: 'incomplete-after' },
      { theme: 'incomplete-before', reason: 'incomplete-before' },
      { theme: 'only-after', reason: 'missing-before' },
      { theme: 'only-before', reason: 'missing-after' },
    ]);
  });

  it('memoizes deep chains and bounds large merger groups without enumerating pairs', () => {
    const chainLength = 5_000;
    const beforeTokens = Array.from({ length: chainLength }, (_, i) =>
      i === chainLength - 1 ? tok(`k${i}`, i + 1) : tok(`k${i}`, i + 1, { alias: `k${i + 1}` }),
    );
    const mergedAfterTokens = beforeTokens.map((t) =>
      t.key === `k${chainLength - 1}` ? tok(t.key, t.line, { alias: 'anchor' }) : t,
    );
    mergedAfterTokens.push(tok('anchor', chainLength + 1));

    const beforeWithAnchor = [...beforeTokens, tok('anchor', chainLength + 1)];
    const result = compareThemeTokenAliasMergers({
      before: { themes: [theme('deep', beforeWithAnchor)] },
      after: { themes: [theme('deep', mergedAfterTokens)] },
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.afterTerminalKey).toBe('anchor');
    expect(result.diagnostics[0]!.partitions).toHaveLength(2);
    expect(result.diagnostics[0]!.partitions[0]!.members).toHaveLength(1);
    expect(result.diagnostics[0]!.partitions[1]!.members).toHaveLength(chainLength);
  });

  it('rejects invalid input, duplicates, ambiguous tokens, and invalid source lines', () => {
    expect(() =>
      compareThemeTokenAliasMergers({
        before: { themes: [theme('dup', [tok('a', 1)]), theme('dup', [tok('b', 1)])] },
        after: { themes: [] },
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      compareThemeTokenAliasMergers({
        before: { themes: [theme('light', [tok('a', 1), tok('a', 2)])] },
        after: { themes: [] },
      }),
    ).toThrow('duplicate token');

    expect(() =>
      compareThemeTokenAliasMergers({
        before: {
          themes: [theme('light', [tok('a', 1, { alias: 'b', value: '#fff' }), tok('b', 2)])],
        },
        after: { themes: [] },
      }),
    ).toThrow('ambiguous token');

    expect(() =>
      compareThemeTokenAliasMergers({
        before: { themes: [theme('light', [tok('a', 0)])] },
        after: { themes: [] },
      }),
    ).toThrow('invalid line');

    expect(() =>
      compareThemeTokenAliasMergers({
        before: { themes: [theme('light', [tok('   ', 1)])] },
        after: { themes: [] },
      }),
    ).toThrow('invalid label');

    expect(() =>
      compareThemeTokenAliasMergers(null as unknown as ThemeTokenAliasMergersInput),
    ).toThrow('invalid input');
  });
});
