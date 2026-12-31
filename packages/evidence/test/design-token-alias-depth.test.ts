import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenAliasDepth,
  DESIGN_TOKEN_ALIAS_DEPTH_VERSION,
  type DesignTokenAliasDepthInput,
} from '../src/design-token-alias-depth.js';

const theme = (
  name: string,
  tokens: readonly { key: string; alias?: string }[],
  complete = true,
) => ({ name, file: `${name}.json`, complete, tokens });

const usage = (themeName: string, key: string, line: number, file = 'src/view.css') => ({
  theme: themeName,
  file,
  line,
  key,
});

describe('design token alias depth', () => {
  it('attributes new depth breaches separately per theme even when consumer references are unchanged', () => {
    const input: DesignTokenAliasDepthInput = {
      maxDepth: 2,
      before: {
        themes: [
          theme('light', [
            { key: 'btn-a', alias: 'surface' },
            { key: 'btn-b', alias: 'surface' },
            { key: 'surface', alias: 'gray' },
            { key: 'gray' },
          ]),
          theme('dark', [
            { key: 'btn-a', alias: 'surface' },
            { key: 'surface', alias: 'night' },
            { key: 'night' },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'btn-a', alias: 'surface' },
            { key: 'btn-b', alias: 'surface' },
            { key: 'surface', alias: 'neutral' },
            { key: 'neutral', alias: 'gray' },
            { key: 'gray' },
          ]),
          theme('dark', [
            { key: 'btn-a', alias: 'surface' },
            { key: 'surface', alias: 'night' },
            { key: 'night' },
          ]),
        ],
      },
      usages: [
        usage('light', 'btn-a', 1, 'src/a.css'),
        usage('light', 'btn-b', 2, 'src/b.css'),
        usage('dark', 'btn-a', 1, 'src/a.css'),
      ],
    };

    const result = compareDesignTokenAliasDepth(input);
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_ALIAS_DEPTH_VERSION);
    expect(result.diagnostics).toEqual([
      {
        code: 'alias-depth-exceeded',
        theme: 'light',
        themeFile: 'light.json',
        file: 'src/a.css',
        line: 1,
        key: 'btn-a',
        maxDepth: 2,
        beforeDepth: 2,
        afterDepth: 3,
        beforeTerminalKey: 'gray',
        afterTerminalKey: 'gray',
      },
      {
        code: 'alias-depth-exceeded',
        theme: 'light',
        themeFile: 'light.json',
        file: 'src/b.css',
        line: 2,
        key: 'btn-b',
        maxDepth: 2,
        beforeDepth: 2,
        afterDepth: 3,
        beforeTerminalKey: 'gray',
        afterTerminalKey: 'gray',
      },
    ]);
  });

  it('allows equality at the configured bound, ignores already-exceeded and repaired chains, and flags maxDepth 0 aliases', () => {
    const result = compareDesignTokenAliasDepth({
      maxDepth: 2,
      before: {
        themes: [
          theme('main', [
            { key: 'exact', alias: 'm1' },
            { key: 'm1', alias: 'base' },
            { key: 'still-deep', alias: 'd1' },
            { key: 'd1', alias: 'd2' },
            { key: 'd2', alias: 'base' },
            { key: 'repaired', alias: 'r1' },
            { key: 'r1', alias: 'r2' },
            { key: 'r2', alias: 'base' },
            { key: 'base' },
          ]),
        ],
      },
      after: {
        themes: [
          theme('main', [
            { key: 'exact', alias: 'm1' },
            { key: 'm1', alias: 'base' },
            { key: 'still-deep', alias: 'd1' },
            { key: 'd1', alias: 'd2' },
            { key: 'd2', alias: 'd3' },
            { key: 'd3', alias: 'base' },
            { key: 'repaired', alias: 'base' },
            { key: 'base' },
          ]),
        ],
      },
      usages: [
        usage('main', 'exact', 1),
        usage('main', 'still-deep', 2),
        usage('main', 'repaired', 3),
        usage('main', 'base', 4),
      ],
    });
    expect(result.diagnostics).toEqual([]);

    const zeroLimit = compareDesignTokenAliasDepth({
      maxDepth: 0,
      before: { themes: [theme('main', [{ key: 'base' }])] },
      after: { themes: [theme('main', [{ key: 'base', alias: 'raw' }, { key: 'raw' }])] },
      usages: [usage('main', 'base', 1)],
    });
    expect(zeroLimit.diagnostics).toEqual([
      {
        code: 'alias-depth-exceeded',
        theme: 'main',
        themeFile: 'main.json',
        file: 'src/view.css',
        line: 1,
        key: 'base',
        maxDepth: 0,
        beforeDepth: 0,
        afterDepth: 1,
        beforeTerminalKey: 'base',
        afterTerminalKey: 'raw',
      },
    ]);
  });

  it('reports retargeting to the same terminal through extra hops exceeding the limit', () => {
    const result = compareDesignTokenAliasDepth({
      maxDepth: 1,
      before: {
        themes: [theme('main', [{ key: 'accent', alias: 'blue' }, { key: 'blue' }])],
      },
      after: {
        themes: [
          theme('main', [
            { key: 'accent', alias: 'brand' },
            { key: 'brand', alias: 'blue' },
            { key: 'blue' },
          ]),
        ],
      },
      usages: [usage('main', 'accent', 5)],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'alias-depth-exceeded',
        theme: 'main',
        themeFile: 'main.json',
        file: 'src/view.css',
        line: 5,
        key: 'accent',
        maxDepth: 1,
        beforeDepth: 1,
        afterDepth: 2,
        beforeTerminalKey: 'blue',
        afterTerminalKey: 'blue',
      },
    ]);
  });

  it('separates unknown themes, incomplete themes, missing targets and cycles from proven breaches', () => {
    const result = compareDesignTokenAliasDepth({
      maxDepth: 1,
      before: {
        themes: [
          theme('known', [
            { key: 'missing-after' },
            { key: 'missing-before', alias: 'absent' },
            { key: 'loop-stem', alias: 'loop-a' },
            { key: 'loop-a', alias: 'loop-b' },
            { key: 'loop-b', alias: 'loop-a' },
            { key: 'ok-before' },
          ]),
          theme('partial', [{ key: 'x' }], false),
        ],
      },
      after: {
        themes: [
          theme('known', [
            { key: 'missing-after', alias: 'gone' },
            { key: 'missing-before', alias: 'a1' },
            { key: 'a1', alias: 'a2' },
            { key: 'a2' },
            { key: 'loop-stem', alias: 'a1' },
            { key: 'loop-a', alias: 'a1' },
            { key: 'ok-before', alias: 'a1' },
          ]),
          theme('partial', [{ key: 'x', alias: 'y' }, { key: 'y', alias: 'z' }, { key: 'z' }]),
        ],
      },
      usages: [
        usage('absent-theme', 'k', 1),
        usage('partial', 'x', 2),
        usage('known', 'missing-before', 3),
        usage('known', 'missing-after', 4),
        usage('known', 'loop-stem', 5),
        usage('known', 'loop-a', 6),
        usage('known', 'ok-before', 7),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-chain',
        reason: 'unknown-theme',
        side: 'before',
        theme: 'absent-theme',
        file: 'src/view.css',
        line: 1,
        key: 'k',
      },
      {
        code: 'unresolved-chain',
        reason: 'missing-reference',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 3,
        key: 'missing-before',
        reference: 'absent',
      },
      {
        code: 'unresolved-chain',
        reason: 'missing-reference',
        side: 'after',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 4,
        key: 'missing-after',
        reference: 'gone',
      },
      {
        code: 'unresolved-chain',
        reason: 'alias-cycle',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 5,
        key: 'loop-stem',
        reference: 'loop-a',
      },
      {
        code: 'unresolved-chain',
        reason: 'alias-cycle',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 6,
        key: 'loop-a',
        reference: 'loop-a',
      },
      {
        code: 'alias-depth-exceeded',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 7,
        key: 'ok-before',
        maxDepth: 1,
        beforeDepth: 0,
        afterDepth: 2,
        beforeTerminalKey: 'ok-before',
        afterTerminalKey: 'a2',
      },
      {
        code: 'unresolved-chain',
        reason: 'incomplete-theme',
        side: 'before',
        theme: 'partial',
        themeFile: 'partial.json',
        file: 'src/view.css',
        line: 2,
        key: 'x',
      },
    ]);
  });

  it('reuses shared suffixes across heavy fan-in within the bounded step budget', () => {
    const suffixLength = 15_000;
    const fanInCount = 500;
    const suffixBefore = Array.from({ length: suffixLength }, (_, index) =>
      index === suffixLength - 1
        ? { key: `s${index}` }
        : { key: `s${index}`, alias: `s${index + 1}` },
    );
    const fanIn = Array.from({ length: fanInCount }, (_, index) => ({
      key: `c${index}`,
      alias: 's0',
    }));
    const extraAfter = [{ key: `s${suffixLength - 1}`, alias: 'tail' }, { key: 'tail' }];
    const result = compareDesignTokenAliasDepth({
      maxDepth: suffixLength,
      before: { themes: [theme('main', [...fanIn, ...suffixBefore])] },
      after: {
        themes: [theme('main', [...fanIn, ...suffixBefore.slice(0, -1), ...extraAfter])],
      },
      usages: Array.from({ length: fanInCount }, (_, index) =>
        usage('main', `c${index}`, index + 1),
      ),
    });

    expect(result.diagnostics).toHaveLength(fanInCount);
    expect(result.diagnostics[0]).toEqual({
      code: 'alias-depth-exceeded',
      theme: 'main',
      themeFile: 'main.json',
      file: 'src/view.css',
      line: 1,
      key: 'c0',
      maxDepth: suffixLength,
      beforeDepth: suffixLength,
      afterDepth: suffixLength + 1,
      beforeTerminalKey: `s${suffixLength - 1}`,
      afterTerminalKey: 'tail',
    });
  });

  it('produces identical output for reordered inputs and deduplicates identical usage coordinates', () => {
    const a: DesignTokenAliasDepthInput = {
      maxDepth: 1,
      before: {
        themes: [
          theme('dark', [{ key: 't' }]),
          theme('light', [{ key: 'a', alias: 'b' }, { key: 'b' }]),
        ],
      },
      after: {
        themes: [
          theme('dark', [{ key: 't', alias: 'd1' }, { key: 'd1', alias: 'd2' }, { key: 'd2' }]),
          theme('light', [{ key: 'a', alias: 'c' }, { key: 'c', alias: 'b' }, { key: 'b' }]),
        ],
      },
      usages: [usage('light', 'a', 10), usage('dark', 't', 2), usage('light', 'a', 10)],
    };
    const b: DesignTokenAliasDepthInput = {
      maxDepth: 1,
      before: {
        themes: [...a.before.themes]
          .reverse()
          .map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
      after: {
        themes: [...a.after.themes]
          .reverse()
          .map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
      usages: [...a.usages].reverse(),
    };

    expect(compareDesignTokenAliasDepth(a)).toEqual(compareDesignTokenAliasDepth(b));
    expect(compareDesignTokenAliasDepth(a).diagnostics).toHaveLength(2);
  });

  it('rejects missing or invalid maxDepth, ambiguous identity, and invalid inputs', () => {
    const base = {
      before: { themes: [theme('main', [{ key: 'a' }])] },
      after: { themes: [theme('main', [{ key: 'a' }])] },
      usages: [usage('main', 'a', 1)],
    };

    for (const bad of [undefined, null, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2']) {
      expect(() =>
        compareDesignTokenAliasDepth({
          ...base,
          maxDepth: bad as unknown as number,
        }),
      ).toThrow('invalid maxDepth');
    }

    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: {
          themes: [theme('main', [{ key: 'a' }]), theme('main', [{ key: 'b' }])],
        },
        after: base.after,
        usages: base.usages,
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: {
          themes: [theme('main', [{ key: 'a' }, { key: 'a', alias: 'b' }])],
        },
        after: base.after,
        usages: base.usages,
      }),
    ).toThrow('duplicate token');

    expect(() =>
      compareDesignTokenAliasDepth({
        ...base,
        maxDepth: 1,
        usages: [usage('main', 'a', 0)],
      }),
    ).toThrow('invalid line');

    expect(() =>
      compareDesignTokenAliasDepth({
        ...base,
        maxDepth: 1,
        usages: [usage('main', '   ', 1)],
      }),
    ).toThrow('invalid label');
  });

  it('enforces bounded theme, token, usage, and label size limits', () => {
    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: {
          themes: Array.from({ length: 501 }, (_, index) => theme(`t${index}`, [])),
        },
        after: { themes: [] },
        usages: [],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: {
          themes: [
            theme(
              'main',
              Array.from({ length: 20_001 }, (_, index) => ({ key: `k${index}` })),
            ),
          ],
        },
        after: { themes: [] },
        usages: [],
      }),
    ).toThrow('resource limit');

    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: { themes: [] },
        after: { themes: [] },
        usages: Array.from({ length: 5_001 }, (_, index) => usage('main', 'a', index + 1)),
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareDesignTokenAliasDepth({
        maxDepth: 1,
        before: { themes: [theme('main', [{ key: 'a'.repeat(1_025) }])] },
        after: { themes: [] },
        usages: [],
      }),
    ).toThrow('invalid label');
  });
});
