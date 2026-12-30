import { describe, expect, it } from 'vitest';
import { compareTokenAliasCycles } from '../src/token-alias-cycles.js';

const theme = (name: string, tokens: { key: string; alias?: string }[], complete = true) => ({
  name,
  file: `${name}.tokens.json`,
  complete,
  tokens,
});

const inventory = (...themes: ReturnType<typeof theme>[]) => ({ themes });

describe('token alias cycles', () => {
  it('reports only newly introduced self and independent cycles, with downstream aliases separate', () => {
    const result = compareTokenAliasCycles({
      before: inventory(theme('light', [{ key: 'stable-a' }, { key: 'stable-b' }])),
      after: inventory(
        theme('light', [
          { key: 'self', alias: 'self' },
          { key: 'a', alias: 'b' },
          { key: 'b', alias: 'a' },
          { key: 'nearby', alias: 'a' },
          { key: 'far', alias: 'nearby' },
        ]),
      ),
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'new-alias-cycle',
        theme: 'light',
        themeFile: 'light.tokens.json',
        memberKeys: ['a', 'b'],
        downstreamAliases: ['far', 'nearby'],
      },
      {
        code: 'new-alias-cycle',
        theme: 'light',
        themeFile: 'light.tokens.json',
        memberKeys: ['self'],
        downstreamAliases: [],
      },
    ]);
  });

  it('is stable under reversed theme and token ordering and scopes identical keys by theme', () => {
    const before = inventory(theme('one', [{ key: 'a' }]), theme('two', [{ key: 'a' }]));
    const after = inventory(
      theme('one', [{ key: 'a', alias: 'a' }]),
      theme('two', [{ key: 'a', alias: 'a' }]),
    );
    const result = compareTokenAliasCycles({ before, after });
    expect(
      compareTokenAliasCycles({
        before: inventory(...[...before.themes].reverse()),
        after: inventory(
          ...[...after.themes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
        ),
      }),
    ).toEqual(result);
    expect(result.diagnostics.map((diagnostic) => diagnostic.theme)).toEqual(['one', 'two']);
  });

  it('ignores unchanged cycles, unresolved references, and incomplete inventories', () => {
    const cyclic = [
      { key: 'a', alias: 'b' },
      { key: 'b', alias: 'a' },
    ];
    expect(
      compareTokenAliasCycles({
        before: inventory(theme('stable', cyclic)),
        after: inventory(theme('stable', [...cyclic, { key: 'dangling', alias: 'absent' }])),
      }).diagnostics,
    ).toEqual([]);
    expect(
      compareTokenAliasCycles({
        before: inventory(theme('partial', [], false)),
        after: inventory(theme('partial', cyclic)),
      }).diagnostics,
    ).toEqual([]);
    expect(
      compareTokenAliasCycles({
        before: inventory(theme('partial', [])),
        after: inventory(theme('partial', cyclic, false)),
      }).diagnostics,
    ).toEqual([]);
  });

  it('handles long chains iteratively within the documented bound', () => {
    const chain = Array.from({ length: 5000 }, (_, i) => ({
      key: `k${i}`,
      ...(i < 4999 ? { alias: `k${i + 1}` } : { alias: 'k4999' }),
    }));
    const result = compareTokenAliasCycles({
      before: inventory(
        theme(
          'long',
          chain.map(({ key }) => ({ key })),
        ),
      ),
      after: inventory(theme('long', chain)),
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'new-alias-cycle',
        theme: 'long',
        themeFile: 'long.tokens.json',
        memberKeys: ['k4999'],
        downstreamAliases: expect.arrayContaining(['k0', 'k4998']),
      },
    ]);
    expect(result.diagnostics[0]!.downstreamAliases).toHaveLength(4999);
  });
});
