import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_THEME_UNIT_PARITY_VERSION,
  compareDesignTokenThemeUnitParity,
  type DesignTokenThemeUnitParityInput,
} from '../src/design-token-theme-unit-parity.js';

const input = (): DesignTokenThemeUnitParityInput => ({
  themes: [
    {
      name: 'dark',
      complete: true,
      tokens: [
        { path: 'space.card', alias: 'space.alias', file: 'dark.json', line: 4 },
        { path: 'space.alias', alias: 'space.base', file: 'dark.json', line: 5 },
        { path: 'space.base', type: 'dimension', unit: 'rem', file: 'dark-v2.json', line: 20 },
      ],
    },
    {
      name: 'light',
      complete: true,
      tokens: [
        { path: 'space.card', alias: 'space.base', file: 'light.json', line: 3 },
        { path: 'space.base', type: 'dimension', unit: 'px', file: 'light.json', line: 11 },
      ],
    },
  ],
  families: [
    {
      tokenPath: 'space.card',
      requiredThemes: ['light', 'dark'],
      allowedUnitGroups: [['px'], ['rem']],
    },
  ],
});

describe('design token theme unit parity', () => {
  it('reports incompatible sibling theme units at terminal source locations', () => {
    expect(compareDesignTokenThemeUnitParity(input())).toEqual({
      comparatorVersion: DESIGN_TOKEN_THEME_UNIT_PARITY_VERSION,
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'incompatible-units',
          theme: 'dark',
          tokenPath: 'space.card',
          file: 'dark-v2.json',
          line: 20,
          unit: 'rem',
        },
        {
          code: 'incompatible-units',
          theme: 'light',
          tokenPath: 'space.card',
          file: 'light.json',
          line: 11,
          unit: 'px',
        },
      ],
    });
  });

  it('accepts explicitly permitted mixed units and is independent of input order', () => {
    const source = input();
    const compatible = {
      ...source,
      families: [{ ...source.families[0]!, allowedUnitGroups: [['px', 'rem']] }],
    };
    expect(compareDesignTokenThemeUnitParity(compatible).diagnostics).toEqual([]);
    const reversed = {
      ...source,
      themes: [...source.themes].reverse(),
      families: [...source.families].reverse(),
    };
    expect(compareDesignTokenThemeUnitParity(reversed)).toEqual(
      compareDesignTokenThemeUnitParity(source),
    );
  });

  it('does not report a family unless every required theme resolves completely', () => {
    const source = input();
    const absent = {
      ...source,
      themes: source.themes.map((theme) =>
        theme.name === 'dark'
          ? { ...theme, tokens: theme.tokens.filter((token) => token.path !== 'space.base') }
          : theme,
      ),
    };
    const cyclic = {
      ...source,
      themes: source.themes.map((theme) =>
        theme.name === 'dark'
          ? {
              ...theme,
              tokens: theme.tokens.map((token) =>
                token.path === 'space.base' ? { ...token, alias: 'space.card' } : token,
              ),
            }
          : theme,
      ),
    };
    const incomplete = {
      ...source,
      themes: source.themes.map((theme) =>
        theme.name === 'dark' ? { ...theme, complete: false } : theme,
      ),
    };
    expect(compareDesignTokenThemeUnitParity(absent).diagnostics).toEqual([]);
    expect(compareDesignTokenThemeUnitParity(cyclic).diagnostics).toEqual([]);
    expect(compareDesignTokenThemeUnitParity(incomplete).diagnostics).toEqual([]);
  });

  it('ignores non-dimension or unitless terminals and requires explicitly listed themes', () => {
    const source = input();
    const data = {
      ...source,
      themes: source.themes.map((theme) => ({
        ...theme,
        tokens: theme.tokens.map((token) =>
          token.path === 'space.base' ? { ...token, type: 'number' } : token,
        ),
      })),
    };
    expect(compareDesignTokenThemeUnitParity(data).diagnostics).toEqual([]);
    expect(() =>
      compareDesignTokenThemeUnitParity({
        ...source,
        families: [{ ...source.families[0]!, requiredThemes: [] }],
      }),
    ).toThrow('invalid family');
  });

  it('rejects duplicate and oversized inputs', () => {
    const source = input();
    expect(() =>
      compareDesignTokenThemeUnitParity({
        ...source,
        themes: [...source.themes, source.themes[0]!],
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      compareDesignTokenThemeUnitParity({
        ...source,
        families: [...source.families, source.families[0]!],
      }),
    ).toThrow('duplicate family');
    expect(() =>
      compareDesignTokenThemeUnitParity({
        ...source,
        themes: [{ ...source.themes[0]!, tokens: [{ ...source.themes[0]!.tokens[0]!, line: 0 }] }],
      }),
    ).toThrow('invalid line');
    expect(() =>
      compareDesignTokenThemeUnitParity({
        ...source,
        families: new Array(5001).fill(source.families[0]),
      }),
    ).toThrow('invalid input');
  });
});
