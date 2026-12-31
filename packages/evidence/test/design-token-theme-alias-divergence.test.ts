import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenThemeAliasDivergence,
  DESIGN_TOKEN_THEME_ALIAS_DIVERGENCE_VERSION,
  type DesignTokenThemeAliasDivergenceInput,
  type DesignTokenThemeAliasTheme,
} from '../src/design-token-theme-alias-divergence.js';

const theme = (
  name: string,
  tokens: readonly { key: string; alias?: string; line: number }[],
  complete = true,
): DesignTokenThemeAliasTheme => ({
  name,
  file: `themes/${name}.json`,
  complete,
  tokens,
});

const usage = (file: string, line: number, key: string) => ({ file, line, key });

describe('design token theme alias divergence', () => {
  it('reports a token usage that newly diverges in just one theme with declaration and usage locations', () => {
    const input: DesignTokenThemeAliasDivergenceInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'button.bg', alias: 'action.primary', line: 10 },
            { key: 'action.primary', alias: 'semantic.brand', line: 20 },
            { key: 'semantic.brand', line: 30 },
          ]),
          theme('dark', [
            { key: 'button.bg', alias: 'action.primary', line: 11 },
            { key: 'action.primary', alias: 'semantic.brand', line: 21 },
            { key: 'semantic.brand', line: 31 },
          ]),
          theme('high-contrast', [
            { key: 'button.bg', alias: 'action.primary', line: 12 },
            { key: 'action.primary', alias: 'semantic.brand', line: 22 },
            { key: 'semantic.brand', line: 32 },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'button.bg', alias: 'action.primary', line: 10 },
            { key: 'action.primary', alias: 'semantic.brand', line: 20 },
            { key: 'semantic.brand', line: 30 },
          ]),
          theme('dark', [
            { key: 'button.bg', alias: 'action.danger', line: 11 },
            { key: 'action.danger', alias: 'semantic.danger', line: 25 },
            { key: 'semantic.danger', line: 35 },
          ]),
          theme('high-contrast', [
            { key: 'button.bg', alias: 'action.primary', line: 12 },
            { key: 'action.primary', alias: 'semantic.brand', line: 22 },
            { key: 'semantic.brand', line: 32 },
          ]),
        ],
      },
      requiredThemes: ['light', 'dark', 'high-contrast'],
      sharedKeys: ['button.bg'],
      usages: [
        usage('src/Button.css', 18, 'button.bg'),
        usage('src/Card.css', 4, 'button.bg'),
        usage('src/Button.css', 18, 'button.bg'),
      ],
    };

    const result = compareDesignTokenThemeAliasDivergence(input);

    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_THEME_ALIAS_DIVERGENCE_VERSION);
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'theme-alias-divergence',
        key: 'button.bg',
        beforeTerminalKey: 'semantic.brand',
        afterGroups: [
          { terminalKey: 'semantic.brand', themes: ['high-contrast', 'light'] },
          { terminalKey: 'semantic.danger', themes: ['dark'] },
        ],
        divergentThemes: ['dark'],
        usages: [
          { file: 'src/Button.css', line: 18 },
          { file: 'src/Card.css', line: 4 },
        ],
        paths: [
          {
            theme: 'dark',
            beforeTerminalKey: 'semantic.brand',
            beforeChain: ['button.bg', 'action.primary', 'semantic.brand'],
            beforeDeclaration: { file: 'themes/dark.json', line: 11 },
            beforeTerminalDeclaration: { file: 'themes/dark.json', line: 31 },
            afterTerminalKey: 'semantic.danger',
            afterChain: ['button.bg', 'action.danger', 'semantic.danger'],
            afterDeclaration: { file: 'themes/dark.json', line: 11 },
            afterTerminalDeclaration: { file: 'themes/dark.json', line: 35 },
          },
          {
            theme: 'high-contrast',
            beforeTerminalKey: 'semantic.brand',
            beforeChain: ['button.bg', 'action.primary', 'semantic.brand'],
            beforeDeclaration: { file: 'themes/high-contrast.json', line: 12 },
            beforeTerminalDeclaration: { file: 'themes/high-contrast.json', line: 32 },
            afterTerminalKey: 'semantic.brand',
            afterChain: ['button.bg', 'action.primary', 'semantic.brand'],
            afterDeclaration: { file: 'themes/high-contrast.json', line: 12 },
            afterTerminalDeclaration: { file: 'themes/high-contrast.json', line: 32 },
          },
          {
            theme: 'light',
            beforeTerminalKey: 'semantic.brand',
            beforeChain: ['button.bg', 'action.primary', 'semantic.brand'],
            beforeDeclaration: { file: 'themes/light.json', line: 10 },
            beforeTerminalDeclaration: { file: 'themes/light.json', line: 30 },
            afterTerminalKey: 'semantic.brand',
            afterChain: ['button.bg', 'action.primary', 'semantic.brand'],
            afterDeclaration: { file: 'themes/light.json', line: 10 },
            afterTerminalDeclaration: { file: 'themes/light.json', line: 30 },
          },
        ],
      },
    ]);
  });

  it('ignores shared intermediate alias changes and different chains reaching the same terminal', () => {
    const input: DesignTokenThemeAliasDivergenceInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'surface.card', alias: 'surface.shared', line: 1 },
            { key: 'surface.shared', alias: 'semantic.canvas', line: 2 },
            { key: 'semantic.canvas', line: 3 },
          ]),
          theme('dark', [
            { key: 'surface.card', alias: 'surface.shared', line: 1 },
            { key: 'surface.shared', alias: 'semantic.canvas', line: 2 },
            { key: 'semantic.canvas', line: 3 },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'surface.card', alias: 'surface.elevated', line: 1 },
            { key: 'surface.elevated', alias: 'surface.shared', line: 2 },
            { key: 'surface.shared', alias: 'semantic.canvas', line: 3 },
            { key: 'semantic.canvas', line: 4 },
          ]),
          theme('dark', [
            { key: 'surface.card', alias: 'semantic.canvas', line: 1 },
            { key: 'semantic.canvas', line: 4 },
          ]),
        ],
      },
      requiredThemes: ['light', 'dark'],
      sharedKeys: ['surface.card'],
      usages: [usage('src/Panel.css', 12, 'surface.card')],
    };

    const result = compareDesignTokenThemeAliasDivergence(input);

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report pre-existing divergence or keys outside sharedKeys', () => {
    const input: DesignTokenThemeAliasDivergenceInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'accent', alias: 'semantic.blue', line: 1 },
            { key: 'semantic.blue', line: 2 },
            { key: 'unlisted', alias: 'semantic.a', line: 3 },
            { key: 'semantic.a', line: 4 },
          ]),
          theme('dark', [
            { key: 'accent', alias: 'semantic.teal', line: 1 },
            { key: 'semantic.teal', line: 2 },
            { key: 'unlisted', alias: 'semantic.a', line: 3 },
            { key: 'semantic.a', line: 4 },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'accent', alias: 'semantic.blue', line: 1 },
            { key: 'semantic.blue', line: 2 },
            { key: 'unlisted', alias: 'semantic.a', line: 3 },
            { key: 'semantic.a', line: 4 },
          ]),
          theme('dark', [
            { key: 'accent', alias: 'semantic.purple', line: 1 },
            { key: 'semantic.purple', line: 2 },
            { key: 'unlisted', alias: 'semantic.b', line: 3 },
            { key: 'semantic.b', line: 4 },
          ]),
        ],
      },
      requiredThemes: ['light', 'dark'],
      sharedKeys: ['accent'],
      usages: [usage('src/Badge.css', 7, 'accent'), usage('src/Badge.css', 8, 'unlisted')],
    };

    const result = compareDesignTokenThemeAliasDivergence(input);

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports missing overrides, alias cycles, unknown themes and incomplete inventories as unresolved', () => {
    const input: DesignTokenThemeAliasDivergenceInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'missing.key', alias: 'absent', line: 1 },
            { key: 'cycle.key', alias: 'cycle.other', line: 2 },
            { key: 'cycle.other', alias: 'cycle.key', line: 3 },
            { key: 'partial.key', alias: 'semantic.ok', line: 4 },
            { key: 'semantic.ok', line: 5 },
          ]),
          theme('dark', [
            { key: 'missing.key', alias: 'semantic.ok', line: 1 },
            { key: 'cycle.key', alias: 'semantic.ok', line: 2 },
            { key: 'partial.key', alias: 'semantic.ok', line: 4 },
            { key: 'semantic.ok', line: 5 },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'missing.key', alias: 'semantic.ok', line: 1 },
            { key: 'cycle.key', alias: 'semantic.ok', line: 2 },
            { key: 'partial.key', alias: 'semantic.ok', line: 4 },
            { key: 'semantic.ok', line: 5 },
          ]),
          theme(
            'dark',
            [
              { key: 'missing.key', alias: 'semantic.ok', line: 1 },
              { key: 'cycle.key', alias: 'semantic.ok', line: 2 },
              { key: 'partial.key', alias: 'semantic.diff', line: 4 },
              { key: 'semantic.diff', line: 5 },
            ],
            false,
          ),
        ],
      },
      requiredThemes: ['light', 'dark', 'hc'],
      sharedKeys: ['missing.key', 'cycle.key', 'partial.key'],
      usages: [
        usage('src/App.css', 1, 'missing.key'),
        usage('src/App.css', 2, 'cycle.key'),
        usage('src/App.css', 3, 'partial.key'),
      ],
    };

    const result = compareDesignTokenThemeAliasDivergence(input);

    expect(result.conclusive).toBe(false);
    expect(result.diagnostics.every((item) => item.code === 'unresolved-chain')).toBe(true);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        {
          code: 'unresolved-chain',
          reason: 'missing-reference',
          side: 'before',
          theme: 'light',
          themeFile: 'themes/light.json',
          key: 'missing.key',
          reference: 'absent',
        },
        {
          code: 'unresolved-chain',
          reason: 'alias-cycle',
          side: 'before',
          theme: 'light',
          themeFile: 'themes/light.json',
          key: 'cycle.key',
          reference: 'cycle.key',
          declaration: { file: 'themes/light.json', line: 2 },
        },
        {
          code: 'unresolved-chain',
          reason: 'incomplete-theme',
          side: 'after',
          theme: 'dark',
          themeFile: 'themes/dark.json',
          key: 'partial.key',
        },
        {
          code: 'unresolved-chain',
          reason: 'unknown-theme',
          side: 'before',
          theme: 'hc',
          key: 'missing.key',
        },
      ]),
    );
  });

  it('rejects duplicate themes, duplicate requiredThemes, duplicate sharedKeys and invalid lines', () => {
    const base: DesignTokenThemeAliasDivergenceInput = {
      before: { themes: [theme('light', [{ key: 'a', line: 1 }])] },
      after: { themes: [theme('light', [{ key: 'a', line: 1 }])] },
      requiredThemes: ['light'],
      sharedKeys: ['a'],
      usages: [usage('src/a.css', 1, 'a')],
    };

    expect(() =>
      compareDesignTokenThemeAliasDivergence({
        ...base,
        before: {
          themes: [
            theme('light', [{ key: 'a', line: 1 }]),
            theme('light', [{ key: 'a', line: 1 }]),
          ],
        },
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      compareDesignTokenThemeAliasDivergence({
        ...base,
        requiredThemes: ['light', 'light'],
      }),
    ).toThrow('duplicate required theme');

    expect(() =>
      compareDesignTokenThemeAliasDivergence({
        ...base,
        sharedKeys: ['a', 'a'],
      }),
    ).toThrow('duplicate shared key');

    expect(() =>
      compareDesignTokenThemeAliasDivergence({
        ...base,
        usages: [usage('src/a.css', 0, 'a')],
      }),
    ).toThrow('invalid line');
  });

  it('is order-independent across themes, tokens, requiredThemes, sharedKeys and usages', () => {
    const makeInput = (reverse: boolean): DesignTokenThemeAliasDivergenceInput => {
      const themesBefore = [
        theme('light', [
          { key: 'surface', alias: 'semantic.base', line: 1 },
          { key: 'semantic.base', line: 2 },
        ]),
        theme('dark', [
          { key: 'surface', alias: 'semantic.base', line: 1 },
          { key: 'semantic.base', line: 2 },
        ]),
      ];
      const themesAfter = [
        theme('light', [
          { key: 'surface', alias: 'semantic.base', line: 1 },
          { key: 'semantic.base', line: 2 },
        ]),
        theme('dark', [
          { key: 'surface', alias: 'semantic.alt', line: 1 },
          { key: 'semantic.alt', line: 3 },
        ]),
      ];
      const usages = [usage('src/z.css', 9, 'surface'), usage('src/a.css', 2, 'surface')];
      return {
        before: { themes: reverse ? [...themesBefore].reverse() : themesBefore },
        after: { themes: reverse ? [...themesAfter].reverse() : themesAfter },
        requiredThemes: reverse ? ['dark', 'light'] : ['light', 'dark'],
        sharedKeys: ['surface'],
        usages: reverse ? [...usages].reverse() : usages,
      };
    };

    expect(compareDesignTokenThemeAliasDivergence(makeInput(false))).toEqual(
      compareDesignTokenThemeAliasDivergence(makeInput(true)),
    );
  });

  it('detects a two-theme split where only one theme moved away from the prior shared terminal', () => {
    const result = compareDesignTokenThemeAliasDivergence({
      before: {
        themes: [
          theme('light', [
            { key: 'fg', alias: 'semantic.text', line: 1 },
            { key: 'semantic.text', line: 2 },
          ]),
          theme('dark', [
            { key: 'fg', alias: 'semantic.text', line: 1 },
            { key: 'semantic.text', line: 2 },
          ]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'fg', alias: 'semantic.text', line: 1 },
            { key: 'semantic.text', line: 2 },
          ]),
          theme('dark', [
            { key: 'fg', alias: 'semantic.muted', line: 1 },
            { key: 'semantic.muted', line: 3 },
          ]),
        ],
      },
      requiredThemes: ['light', 'dark'],
      sharedKeys: ['fg'],
      usages: [usage('src/Text.css', 5, 'fg')],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    const diag = result.diagnostics[0]!;
    expect(diag.code).toBe('theme-alias-divergence');
    if (diag.code === 'theme-alias-divergence') {
      expect(diag.divergentThemes).toEqual(['dark']);
      expect(diag.beforeTerminalKey).toBe('semantic.text');
      expect(diag.afterGroups).toEqual([
        { terminalKey: 'semantic.muted', themes: ['dark'] },
        { terminalKey: 'semantic.text', themes: ['light'] },
      ]);
    }
  });
});
