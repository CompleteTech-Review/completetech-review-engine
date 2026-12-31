import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_THEME_CYCLE_DELTA_VERSION,
  analyzeDesignTokenThemeCycleDelta,
  type DesignTokenBaseInventory,
  type DesignTokenThemeOverride,
} from '../src/design-token-theme-cycle-delta.js';

const base = (
  tokens: { key: string; alias?: string }[],
  complete = true,
): DesignTokenBaseInventory => ({
  file: 'base.tokens.json',
  complete,
  tokens,
});

const theme = (
  name: string,
  overrides: { key: string; alias?: string }[],
  complete = true,
): DesignTokenThemeOverride => ({
  name,
  file: `${name}.tokens.json`,
  complete,
  overrides,
});

const staticProvenance = {
  source: 'static_tool' as const,
  evidenceLevel: 'static_tool' as const,
  verified: true,
};

describe('design token theme cycle delta', () => {
  it('separates inherited cycles from cycles introduced by a theme override and excludes downstream dependants from memberKeys', () => {
    const result = analyzeDesignTokenThemeCycleDelta({
      base: base([
        { key: 'legacy-a', alias: 'legacy-b' },
        { key: 'legacy-b', alias: 'legacy-a' },
        { key: 'surface', alias: 'card' },
        { key: 'card', alias: 'panel' },
        { key: 'panel' },
        { key: 'button', alias: 'surface' },
        { key: 'icon', alias: 'button' },
      ]),
      themes: [theme('dark', [{ key: 'panel', alias: 'surface' }])],
      provenance: staticProvenance,
    });

    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_THEME_CYCLE_DELTA_VERSION);
    expect(result.conclusive).toBe(true);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.incompleteThemes).toEqual([]);
    expect(result.repairedCycles).toEqual([]);

    expect(result.inheritedCycles).toEqual([
      {
        code: 'inherited-alias-cycle',
        theme: 'dark',
        themeFile: 'dark.tokens.json',
        identity: JSON.stringify(['dark', ['legacy-a', 'legacy-b']]),
        memberKeys: ['legacy-a', 'legacy-b'],
        downstreamAliases: [],
      },
    ]);

    expect(result.introducedCycles).toEqual([
      {
        code: 'theme-override-alias-cycle',
        theme: 'dark',
        themeFile: 'dark.tokens.json',
        identity: JSON.stringify(['dark', ['card', 'panel', 'surface']]),
        memberKeys: ['card', 'panel', 'surface'],
        downstreamAliases: ['button', 'icon'],
        contributingOverrideEdges: [{ key: 'panel', alias: 'surface' }],
      },
    ]);
  });

  it('isolates disjoint themes overriding the same alias', () => {
    const input = {
      base: base([{ key: 'a', alias: 'b' }, { key: 'b' }, { key: 'c' }]),
      themes: [
        theme('dark', [{ key: 'b', alias: 'a' }]),
        theme('light', [{ key: 'b', alias: 'c' }]),
      ],
    };

    const result = analyzeDesignTokenThemeCycleDelta(input);

    expect(result.evidenceLevel).toBeNull();
    expect(result.inheritedCycles).toEqual([]);
    expect(result.repairedCycles).toEqual([]);
    expect(result.introducedCycles).toEqual([
      {
        code: 'theme-override-alias-cycle',
        theme: 'dark',
        themeFile: 'dark.tokens.json',
        identity: JSON.stringify(['dark', ['a', 'b']]),
        memberKeys: ['a', 'b'],
        downstreamAliases: [],
        contributingOverrideEdges: [{ key: 'b', alias: 'a' }],
      },
    ]);
  });

  it('detects a self-loop introduced by an override and records the previous alias', () => {
    const result = analyzeDesignTokenThemeCycleDelta({
      base: base([
        { key: 'accent', alias: 'brand' },
        { key: 'brand' },
        { key: 'link', alias: 'accent' },
      ]),
      themes: [theme('high-contrast', [{ key: 'accent', alias: 'accent' }])],
    });

    expect(result.introducedCycles).toEqual([
      {
        code: 'theme-override-alias-cycle',
        theme: 'high-contrast',
        themeFile: 'high-contrast.tokens.json',
        identity: JSON.stringify(['high-contrast', ['accent']]),
        memberKeys: ['accent'],
        downstreamAliases: ['link'],
        contributingOverrideEdges: [{ key: 'accent', alias: 'accent', previousAlias: 'brand' }],
      },
    ]);
  });

  it('reports a repaired base cycle when a theme override breaks it', () => {
    const result = analyzeDesignTokenThemeCycleDelta({
      base: base([
        { key: 'a', alias: 'b' },
        { key: 'b', alias: 'a' },
        { key: 'leaf', alias: 'a' },
      ]),
      themes: [
        theme('repaired-clear', [{ key: 'a' }]),
        theme('repaired-redirect', [{ key: 'a', alias: 'safe' }, { key: 'safe' }]),
        theme('unchanged', []),
      ],
    });

    expect(result.introducedCycles).toEqual([]);
    expect(result.inheritedCycles).toEqual([
      {
        code: 'inherited-alias-cycle',
        theme: 'unchanged',
        themeFile: 'unchanged.tokens.json',
        identity: JSON.stringify(['unchanged', ['a', 'b']]),
        memberKeys: ['a', 'b'],
        downstreamAliases: ['leaf'],
      },
    ]);
    expect(result.repairedCycles).toEqual([
      {
        code: 'repaired-base-alias-cycle',
        theme: 'repaired-clear',
        themeFile: 'repaired-clear.tokens.json',
        identity: JSON.stringify(['repaired-clear', ['a', 'b']]),
        memberKeys: ['a', 'b'],
        downstreamAliases: ['leaf'],
      },
      {
        code: 'repaired-base-alias-cycle',
        theme: 'repaired-redirect',
        themeFile: 'repaired-redirect.tokens.json',
        identity: JSON.stringify(['repaired-redirect', ['a', 'b']]),
        memberKeys: ['a', 'b'],
        downstreamAliases: ['leaf'],
      },
    ]);
  });

  it('produces identical output when base tokens, overrides, and themes are reordered', () => {
    const baseTokens = [
      { key: 'a', alias: 'b' },
      { key: 'b', alias: 'c' },
      { key: 'c' },
      { key: 'd', alias: 'e' },
      { key: 'e', alias: 'd' },
      { key: 'dep', alias: 'a' },
    ];
    const themes = [
      theme('zeta', [
        { key: 'c', alias: 'a' },
        { key: 'x', alias: 'x' },
      ]),
      theme('alpha', [{ key: 'd' }]),
    ];

    const forward = analyzeDesignTokenThemeCycleDelta({
      base: base(baseTokens),
      themes,
    });
    const reversed = analyzeDesignTokenThemeCycleDelta({
      base: base([...baseTokens].reverse()),
      themes: [...themes]
        .reverse()
        .map((entry) => ({ ...entry, overrides: [...entry.overrides].reverse() })),
    });

    expect(reversed).toEqual(forward);
  });

  it('does not treat a missing target as a cycle', () => {
    const result = analyzeDesignTokenThemeCycleDelta({
      base: base([{ key: 'a', alias: 'b' }, { key: 'b' }]),
      themes: [theme('dark', [{ key: 'b', alias: 'missing-target' }])],
    });

    expect(result.introducedCycles).toEqual([]);
    expect(result.inheritedCycles).toEqual([]);
    expect(result.repairedCycles).toEqual([]);
  });

  it('only assigns static_tool when provenance requirements and completeness are met', () => {
    const cleanInput = {
      base: base([{ key: 'a' }]),
      themes: [theme('dark', [{ key: 'a', alias: 'a' }])],
    };

    expect(analyzeDesignTokenThemeCycleDelta(cleanInput).evidenceLevel).toBeNull();
    expect(
      analyzeDesignTokenThemeCycleDelta({
        ...cleanInput,
        provenance: { source: 'model_inferred', evidenceLevel: 'static_tool', verified: true },
      }).evidenceLevel,
    ).toBeNull();
    expect(
      analyzeDesignTokenThemeCycleDelta({
        ...cleanInput,
        provenance: { source: 'static_tool', evidenceLevel: 'model_inferred', verified: true },
      }).evidenceLevel,
    ).toBeNull();
    expect(
      analyzeDesignTokenThemeCycleDelta({
        ...cleanInput,
        provenance: { source: 'static_tool', evidenceLevel: 'static_tool', verified: false },
      }).evidenceLevel,
    ).toBeNull();
    expect(
      analyzeDesignTokenThemeCycleDelta({
        ...cleanInput,
        provenance: { source: 'static_tool', evidenceLevel: 'static_tool' },
      }).evidenceLevel,
    ).toBeNull();
    expect(
      analyzeDesignTokenThemeCycleDelta({
        ...cleanInput,
        provenance: staticProvenance,
      }).evidenceLevel,
    ).toBe('static_tool');
  });

  it('marks incomplete base or theme inventories inconclusive without assigning static_tool', () => {
    const incompleteBase = analyzeDesignTokenThemeCycleDelta({
      base: base([{ key: 'a', alias: 'a' }], false),
      themes: [theme('dark', [{ key: 'b', alias: 'b' }])],
      provenance: staticProvenance,
    });
    expect(incompleteBase.conclusive).toBe(false);
    expect(incompleteBase.evidenceLevel).toBeNull();
    expect(incompleteBase.incompleteBase).toBe(true);
    expect(incompleteBase.introducedCycles).toEqual([]);
    expect(incompleteBase.inheritedCycles).toEqual([]);

    const incompleteTheme = analyzeDesignTokenThemeCycleDelta({
      base: base([{ key: 'a' }]),
      themes: [
        theme('partial', [{ key: 'a', alias: 'a' }], false),
        theme('complete', [{ key: 'a', alias: 'a' }], true),
      ],
      provenance: staticProvenance,
    });
    expect(incompleteTheme.conclusive).toBe(false);
    expect(incompleteTheme.evidenceLevel).toBeNull();
    expect(incompleteTheme.incompleteThemes).toEqual(['partial']);
    expect(incompleteTheme.introducedCycles.map((cycle) => cycle.theme)).toEqual(['complete']);
  });

  it('rejects malformed, duplicate, and oversized inputs without mutating caller data', () => {
    expect(() =>
      analyzeDesignTokenThemeCycleDelta({
        base: base([{ key: 'a' }, { key: 'a' }]),
        themes: [],
      }),
    ).toThrow('duplicate token');

    expect(() =>
      analyzeDesignTokenThemeCycleDelta({
        base: base([{ key: 'a' }]),
        themes: [theme('dark', [{ key: 'a' }, { key: 'a', alias: 'a' }])],
      }),
    ).toThrow('duplicate override');

    expect(() =>
      analyzeDesignTokenThemeCycleDelta({
        base: base([{ key: 'a' }]),
        themes: [theme('dark', []), theme('dark', [])],
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      analyzeDesignTokenThemeCycleDelta({
        base: base([{ key: '   ' }]),
        themes: [],
      }),
    ).toThrow('invalid label');

    expect(() =>
      analyzeDesignTokenThemeCycleDelta({
        base: base([{ key: 'a' }]),
        themes: [theme('dark', [])],
        provenance: 'static_tool' as unknown as typeof staticProvenance,
      }),
    ).toThrow('invalid provenance');

    const frozen = Object.freeze({
      base: Object.freeze({
        file: 'base.tokens.json',
        complete: true,
        tokens: Object.freeze([Object.freeze({ key: 'a' })]),
      }),
      themes: Object.freeze([
        Object.freeze({
          name: 'dark',
          file: 'dark.tokens.json',
          complete: true,
          overrides: Object.freeze([Object.freeze({ key: 'a', alias: 'a' })]),
        }),
      ]),
    });
    expect(() => analyzeDesignTokenThemeCycleDelta(frozen)).not.toThrow();
  });

  it('handles long chains iteratively without stack overflow', () => {
    const tokens = Array.from({ length: 4000 }, (_, i) => ({
      key: `k${i}`,
      ...(i < 3999 ? { alias: `k${i + 1}` } : {}),
    }));
    const result = analyzeDesignTokenThemeCycleDelta({
      base: base(tokens),
      themes: [theme('loop', [{ key: 'k3999', alias: 'k3999' }])],
    });

    expect(result.introducedCycles).toHaveLength(1);
    expect(result.introducedCycles[0]!.memberKeys).toEqual(['k3999']);
    expect(result.introducedCycles[0]!.downstreamAliases).toHaveLength(3999);
    expect(result.introducedCycles[0]!.contributingOverrideEdges).toEqual([
      { key: 'k3999', alias: 'k3999' },
    ]);
  });
});
