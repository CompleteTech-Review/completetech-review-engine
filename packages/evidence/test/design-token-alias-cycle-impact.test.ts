import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenAliasCycleImpact,
  DESIGN_TOKEN_ALIAS_CYCLE_IMPACT_VERSION,
  type DesignTokenAliasCycleImpactInput,
} from '../src/design-token-alias-cycle-impact.js';

const theme = (
  name: string,
  tokens: readonly { key: string; alias?: string }[],
  complete = true,
) => ({ name, file: `${name}.tokens.json`, complete, tokens });

const usage = (themeName: string, key: string, file: string, line: number) => ({
  theme: themeName,
  file,
  line,
  key,
});

describe('design token alias cycle impact', () => {
  it('groups usages sharing a cyclic tail and reports the cycle witness once', () => {
    const input: DesignTokenAliasCycleImpactInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'base' },
            { key: 'a', alias: 'base' },
            { key: 'b', alias: 'a' },
            { key: 'shared', alias: 'a' },
            { key: 'left', alias: 'shared' },
            { key: 'right', alias: 'shared' },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'base' },
            { key: 'a', alias: 'b' },
            { key: 'b', alias: 'a' },
            { key: 'shared', alias: 'a' },
            { key: 'left', alias: 'shared' },
            { key: 'right', alias: 'shared' },
            { key: 'unused', alias: 'shared' },
          ]),
        ],
      },
      usages: [
        usage('light', 'right', 'src/panel.css', 20),
        usage('light', 'left', 'src/card.css', 10),
        usage('light', 'left', 'src/card.css', 10),
        usage('light', 'b', 'src/badge.css', 5),
      ],
    };

    const result = compareDesignTokenAliasCycleImpact(input);
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_ALIAS_CYCLE_IMPACT_VERSION);
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['a', 'b'],
        upstreamAliases: ['left', 'right', 'shared'],
        usages: [
          { file: 'src/badge.css', line: 5, key: 'b' },
          { file: 'src/card.css', line: 10, key: 'left' },
          { file: 'src/panel.css', line: 20, key: 'right' },
        ],
      },
    ]);
  });

  it('detects a newly introduced self-loop with and without upstream aliases', () => {
    const result = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [theme('light', [{ key: 'self' }, { key: 'caller', alias: 'self' }])],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'self', alias: 'self' },
            { key: 'caller', alias: 'self' },
          ]),
        ],
      },
      usages: [usage('light', 'self', 'src/a.css', 1)],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['self'],
        upstreamAliases: [],
        usages: [{ file: 'src/a.css', line: 1, key: 'self' }],
      },
    ]);

    const withUpstream = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [theme('light', [{ key: 'self' }, { key: 'caller', alias: 'self' }])],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'self', alias: 'self' },
            { key: 'caller', alias: 'self' },
          ]),
        ],
      },
      usages: [usage('light', 'caller', 'src/b.css', 2)],
    });

    expect(withUpstream.diagnostics).toEqual([
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['self'],
        upstreamAliases: ['caller'],
        usages: [{ file: 'src/b.css', line: 2, key: 'caller' }],
      },
    ]);
  });

  it('separates two independent cycles within the same theme', () => {
    const result = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [
          theme('light', [
            { key: 'a' },
            { key: 'b', alias: 'a' },
            { key: 'u1', alias: 'a' },
            { key: 'x' },
            { key: 'y', alias: 'x' },
            { key: 'u2', alias: 'x' },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'a', alias: 'b' },
            { key: 'b', alias: 'a' },
            { key: 'u1', alias: 'a' },
            { key: 'x', alias: 'y' },
            { key: 'y', alias: 'x' },
            { key: 'u2', alias: 'x' },
          ]),
        ],
      },
      usages: [usage('light', 'u2', 'src/two.css', 2), usage('light', 'u1', 'src/one.css', 1)],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['a', 'b'],
        upstreamAliases: ['u1'],
        usages: [{ file: 'src/one.css', line: 1, key: 'u1' }],
      },
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['x', 'y'],
        upstreamAliases: ['u2'],
        usages: [{ file: 'src/two.css', line: 2, key: 'u2' }],
      },
    ]);
  });

  it('scopes resolution strictly to each theme when overrides share identical keys', () => {
    const result = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [
          theme('light', [{ key: 'surface', alias: 'base' }, { key: 'base' }]),
          theme('dark', [{ key: 'surface', alias: 'base' }, { key: 'base' }]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'surface', alias: 'base' },
            { key: 'base', alias: 'surface' },
          ]),
          theme('dark', [{ key: 'surface', alias: 'base' }, { key: 'base' }]),
        ],
      },
      usages: [
        usage('light', 'surface', 'src/app.css', 12),
        usage('dark', 'surface', 'src/app.css', 12),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'newly-cyclic-usage',
        theme: 'light',
        themeFile: 'light.tokens.json',
        cycleMemberKeys: ['base', 'surface'],
        upstreamAliases: [],
        usages: [{ file: 'src/app.css', line: 12, key: 'surface' }],
      },
    ]);
  });

  it('excludes missing tokens, already cyclic paths, repaired chains, renamed terminals, and incomplete themes', () => {
    const result = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [
          theme('light', [
            { key: 'missing-after', alias: 'base' },
            { key: 'base' },
            { key: 'missing-before', alias: 'absent' },
            { key: 'already-a', alias: 'already-b' },
            { key: 'already-b', alias: 'already-a' },
            { key: 'repaired-a', alias: 'repaired-b' },
            { key: 'repaired-b', alias: 'repaired-a' },
            { key: 'renamed', alias: 'old-terminal' },
            { key: 'old-terminal' },
          ]),
          theme('incomplete-before', [{ key: 't' }], false),
          theme('incomplete-after', [{ key: 't' }], true),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'missing-after', alias: 'gone' },
            { key: 'base' },
            { key: 'missing-before', alias: 'missing-before' },
            { key: 'already-a', alias: 'already-b' },
            { key: 'already-b', alias: 'already-a' },
            { key: 'repaired-a', alias: 'repaired-b' },
            { key: 'repaired-b' },
            { key: 'renamed', alias: 'new-terminal' },
            { key: 'new-terminal' },
          ]),
          theme('incomplete-before', [{ key: 't', alias: 't' }], true),
          theme('incomplete-after', [{ key: 't', alias: 't' }], false),
        ],
      },
      usages: [
        usage('light', 'missing-after', 'src/cases.css', 1),
        usage('light', 'missing-before', 'src/cases.css', 2),
        usage('light', 'already-a', 'src/cases.css', 3),
        usage('light', 'repaired-a', 'src/cases.css', 4),
        usage('light', 'renamed', 'src/cases.css', 5),
        usage('incomplete-before', 't', 'src/cases.css', 6),
        usage('incomplete-after', 't', 'src/cases.css', 7),
        usage('absent-theme', 't', 'src/cases.css', 8),
      ],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical output under permuted theme, token, and usage ordering', () => {
    const beforeThemes = [
      theme('alpha', [{ key: 'a' }, { key: 'b', alias: 'a' }, { key: 'entry', alias: 'b' }]),
      theme('beta', [{ key: 'x' }, { key: 'y', alias: 'x' }]),
    ];
    const afterThemes = [
      theme('alpha', [
        { key: 'a', alias: 'b' },
        { key: 'b', alias: 'a' },
        { key: 'entry', alias: 'b' },
      ]),
      theme('beta', [
        { key: 'x', alias: 'x' },
        { key: 'y', alias: 'x' },
      ]),
    ];
    const usages = [
      usage('alpha', 'entry', 'src/alpha.css', 3),
      usage('beta', 'y', 'src/beta.css', 7),
    ];

    const forward = compareDesignTokenAliasCycleImpact({
      before: { themes: beforeThemes },
      after: { themes: afterThemes },
      usages,
    });
    const permuted = compareDesignTokenAliasCycleImpact({
      before: {
        themes: [...beforeThemes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
      after: {
        themes: [...afterThemes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      },
      usages: [...usages].reverse(),
    });

    expect(permuted).toEqual(forward);
    expect(forward.diagnostics.map((d) => d.theme)).toEqual(['alpha', 'beta']);
  });

  it('handles a long chain iteratively within the traversal bound', () => {
    const count = 5_000;
    const beforeTokens = Array.from({ length: count }, (_, i) => ({
      key: `k${i}`,
      ...(i < count - 1 ? { alias: `k${i + 1}` } : {}),
    }));
    const afterTokens = Array.from({ length: count }, (_, i) => ({
      key: `k${i}`,
      alias: i < count - 1 ? `k${i + 1}` : 'k4999',
    }));

    const result = compareDesignTokenAliasCycleImpact({
      before: { themes: [theme('long', beforeTokens)] },
      after: { themes: [theme('long', afterTokens)] },
      usages: [usage('long', 'k0', 'src/deep.css', 1), usage('long', 'k1', 'src/deep.css', 2)],
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.cycleMemberKeys).toEqual(['k4999']);
    expect(result.diagnostics[0]!.upstreamAliases).toHaveLength(4_999);
    expect(result.diagnostics[0]!.usages).toEqual([
      { file: 'src/deep.css', line: 1, key: 'k0' },
      { file: 'src/deep.css', line: 2, key: 'k1' },
    ]);
  });

  it('rejects duplicate themes, duplicate keys, invalid lines, and oversized inputs', () => {
    expect(() =>
      compareDesignTokenAliasCycleImpact({
        before: {
          themes: [theme('dup', [{ key: 'a' }]), theme('dup', [{ key: 'b' }])],
        },
        after: { themes: [] },
        usages: [],
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      compareDesignTokenAliasCycleImpact({
        before: {
          themes: [theme('t', [{ key: 'a' }, { key: 'a' }])],
        },
        after: { themes: [] },
        usages: [],
      }),
    ).toThrow('duplicate token');

    expect(() =>
      compareDesignTokenAliasCycleImpact({
        before: { themes: [] },
        after: { themes: [] },
        usages: [usage('t', 'a', 'src/a.css', 0)],
      }),
    ).toThrow('invalid line');

    expect(() =>
      compareDesignTokenAliasCycleImpact({
        before: { themes: [] },
        after: { themes: [] },
        usages: Array.from({ length: 5_001 }, (_, i) => usage('t', 'a', 'src/a.css', i + 1)),
      }),
    ).toThrow('invalid input');
  });
});
