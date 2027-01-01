import { describe, expect, it } from 'vitest';
import { compareThemeStatePalettePermutation } from '../src/theme-state-palette-permutation.js';
import type { DesignTokenStateToken } from '../src/design-token-state-distinction.js';

const usagePair = {
  component: 'Button',
  first: { state: 'default', file: 'src/button.css', line: 3, key: 'button.default' },
  second: { state: 'disabled', file: 'src/button.css', line: 8, key: 'button.disabled' },
};

function directSwapInput() {
  return {
    before: {
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [
            { key: 'button.default', color: '#123456' },
            { key: 'button.disabled', color: '#aabbcc' },
          ] as DesignTokenStateToken[],
        },
      ],
    },
    after: {
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [
            { key: 'button.default', color: '#AABBCCff' },
            { key: 'button.disabled', color: '#123456' },
          ] as DesignTokenStateToken[],
        },
      ],
    },
    pairs: [usagePair],
  };
}

describe('theme state palette permutation', () => {
  it('reports direct swaps with normalized colors and preserves both usage locations', () => {
    expect(compareThemeStatePalettePermutation(directSwapInput())).toEqual({
      comparatorVersion: '1.0.0',
      diagnostics: [
        {
          code: 'state-colors-swapped',
          theme: 'light',
          themeFile: 'light.json',
          component: 'Button',
          first: usagePair.first,
          second: usagePair.second,
          beforeColors: ['#123456', '#AABBCC'],
          afterColors: ['#AABBCC', '#123456'],
          evidenceCeiling: 'static_tool',
        },
      ],
    });
  });

  it('reports alias-mediated exchanges across multi-hop alias chains', () => {
    const input = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'button.default', alias: 'surface.primary' },
              { key: 'surface.primary', alias: 'blue' },
              { key: 'blue', color: '#112233' },
              { key: 'button.disabled', alias: 'surface.muted' },
              { key: 'surface.muted', color: '#445566' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'light-next.json',
            complete: true,
            tokens: [
              { key: 'button.default', alias: 'surface.muted' },
              { key: 'surface.muted', alias: 'gray' },
              { key: 'gray', color: '#445566ff' },
              { key: 'button.disabled', alias: 'blue' },
              { key: 'blue', color: '#112233' },
            ],
          },
        ],
      },
      pairs: [usagePair],
    };

    expect(compareThemeStatePalettePermutation(input)).toEqual({
      comparatorVersion: '1.0.0',
      diagnostics: [
        {
          code: 'state-colors-swapped',
          theme: 'light',
          themeFile: 'light-next.json',
          component: 'Button',
          first: usagePair.first,
          second: usagePair.second,
          beforeColors: ['#112233', '#445566'],
          afterColors: ['#445566', '#112233'],
          evidenceCeiling: 'static_tool',
        },
      ],
    });
  });

  it('ignores representation-only changes and unchanged themes', () => {
    const representationOnly = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'button.default', color: '#123456' },
              { key: 'button.disabled', alias: 'gray' },
              { key: 'gray', color: '#aabbcc' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'button.default', alias: 'primary' },
              { key: 'primary', color: '#123456FF' },
              { key: 'button.disabled', color: '#AABBCC' },
            ],
          },
        ],
      },
      pairs: [usagePair],
    };
    expect(compareThemeStatePalettePermutation(representationOnly).diagnostics).toEqual([]);

    const unchanged = directSwapInput();
    unchanged.after.themes[0]!.tokens = [...unchanged.before.themes[0]!.tokens];
    expect(compareThemeStatePalettePermutation(unchanged).diagnostics).toEqual([]);
  });

  it('scopes comparisons to the same theme and ignores ordinary palette replacements and collapses', () => {
    const multiTheme = directSwapInput();
    multiTheme.before.themes.push({
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'button.default', color: '#AABBCC' },
        { key: 'button.disabled', color: '#123456' },
      ],
    });
    multiTheme.after.themes.push({
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'button.default', color: '#AABBCC' },
        { key: 'button.disabled', color: '#123456' },
      ],
    });
    expect(compareThemeStatePalettePermutation(multiTheme).diagnostics.map((d) => d.theme)).toEqual(
      ['light'],
    );

    const ordinaryReplacement = directSwapInput();
    ordinaryReplacement.after.themes[0]!.tokens = [
      { key: 'button.default', color: '#223344' },
      { key: 'button.disabled', color: '#556677' },
    ];
    expect(compareThemeStatePalettePermutation(ordinaryReplacement).diagnostics).toEqual([]);

    const oneWayMove = directSwapInput();
    oneWayMove.after.themes[0]!.tokens = [
      { key: 'button.default', color: '#AABBCC' },
      { key: 'button.disabled', color: '#556677' },
    ];
    expect(compareThemeStatePalettePermutation(oneWayMove).diagnostics).toEqual([]);

    const collapse = directSwapInput();
    collapse.after.themes[0]!.tokens = [
      { key: 'button.default', color: '#123456' },
      { key: 'button.disabled', color: '#123456' },
    ];
    expect(compareThemeStatePalettePermutation(collapse).diagnostics).toEqual([]);

    const previouslyEqual = directSwapInput();
    previouslyEqual.before.themes[0]!.tokens = [
      { key: 'button.default', color: '#123456' },
      { key: 'button.disabled', color: '#123456' },
    ];
    expect(compareThemeStatePalettePermutation(previouslyEqual).diagnostics).toEqual([]);
  });

  it('treats missing themes, incomplete inventories, dangling aliases, cycles and unsupported colors as inconclusive', () => {
    const missingTheme = directSwapInput();
    missingTheme.after.themes = [];
    expect(compareThemeStatePalettePermutation(missingTheme).diagnostics).toEqual([]);

    const incompleteBefore = directSwapInput();
    incompleteBefore.before.themes[0]!.complete = false;
    expect(compareThemeStatePalettePermutation(incompleteBefore).diagnostics).toEqual([]);

    const incompleteAfter = directSwapInput();
    incompleteAfter.after.themes[0]!.complete = false;
    expect(compareThemeStatePalettePermutation(incompleteAfter).diagnostics).toEqual([]);

    const danglingAlias = directSwapInput();
    danglingAlias.after.themes[0]!.tokens = [
      { key: 'button.default', alias: 'missing' },
      { key: 'button.disabled', color: '#123456' },
    ];
    expect(compareThemeStatePalettePermutation(danglingAlias).diagnostics).toEqual([]);

    const cycle = directSwapInput();
    cycle.after.themes[0]!.tokens = [
      { key: 'button.default', alias: 'loop' },
      { key: 'loop', alias: 'button.default' },
      { key: 'button.disabled', color: '#123456' },
    ];
    expect(compareThemeStatePalettePermutation(cycle).diagnostics).toEqual([]);

    const unsupportedColor = directSwapInput();
    unsupportedColor.after.themes[0]!.tokens = [
      { key: 'button.default', color: '#AABBCC80' },
      { key: 'button.disabled', color: '#123456' },
    ];
    expect(compareThemeStatePalettePermutation(unsupportedColor).diagnostics).toEqual([]);
  });

  it('produces stable output for reordered inputs and rejects malformed records', () => {
    const value = directSwapInput();
    const expected = compareThemeStatePalettePermutation(value);
    const reversedPair = {
      ...usagePair,
      first: usagePair.second,
      second: usagePair.first,
    };
    expect(
      compareThemeStatePalettePermutation({
        before: {
          themes: [...value.before.themes]
            .reverse()
            .map((theme) => ({ ...theme, tokens: [...theme.tokens].reverse() })),
        },
        after: {
          themes: [...value.after.themes]
            .reverse()
            .map((theme) => ({ ...theme, tokens: [...theme.tokens].reverse() })),
        },
        pairs: [reversedPair, ...value.pairs].reverse(),
      }),
    ).toEqual(expected);

    expect(() =>
      compareThemeStatePalettePermutation({
        ...value,
        pairs: [{ ...usagePair, first: { ...usagePair.first, line: 0 } }],
      }),
    ).toThrow('invalid line');

    expect(() =>
      compareThemeStatePalettePermutation({
        ...value,
        pairs: [{ ...usagePair, second: { ...usagePair.second, state: usagePair.first.state } }],
      }),
    ).toThrow('duplicate state');

    expect(() =>
      compareThemeStatePalettePermutation({
        ...value,
        after: {
          themes: [
            {
              ...value.after.themes[0]!,
              tokens: [{ key: 'button.default', alias: 'x', color: '#123456' }],
            },
          ],
        },
      }),
    ).toThrow('ambiguous token');
  });
});
