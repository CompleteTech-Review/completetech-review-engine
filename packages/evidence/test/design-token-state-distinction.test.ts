import { describe, expect, it } from 'vitest';
import { compareDesignTokenStateDistinction } from '../src/design-token-state-distinction.js';

const usagePair = {
  component: 'Button',
  first: { state: 'default', file: 'src/button.css', line: 3, key: 'button.default' },
  second: { state: 'disabled', file: 'src/button.css', line: 8, key: 'button.disabled' },
};

function input() {
  return {
    before: {
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [
            { key: 'button.default', alias: 'blue' },
            { key: 'blue', color: '#123456' },
            { key: 'button.disabled', alias: 'gray' },
            { key: 'gray', color: '#AABBCC' },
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
            { key: 'button.default', alias: 'shared' },
            { key: 'button.disabled', alias: 'shared' },
            { key: 'shared', color: '#abcdefFF' },
          ],
        },
      ],
    },
    pairs: [usagePair],
  };
}

describe('design token state distinction', () => {
  it('reports collapsed states after resolving aliases and normalizing opaque sRGB colors', () => {
    expect(compareDesignTokenStateDistinction(input())).toEqual({
      comparatorVersion: '1.0.0',
      diagnostics: [
        {
          code: 'state-colors-collapsed',
          theme: 'light',
          themeFile: 'light.json',
          component: 'Button',
          first: usagePair.first,
          second: usagePair.second,
          beforeColors: ['#123456', '#AABBCC'],
          afterColor: '#ABCDEF',
          evidenceCeiling: 'static_tool',
        },
      ],
    });
  });

  it('finds equal colors reached through different alias paths and limits findings to affected themes', () => {
    const value = input();
    value.before.themes[0]!.tokens = [
      { key: 'button.default', alias: 'a' },
      { key: 'a', alias: 'blue' },
      { key: 'blue', color: '#010203' },
      { key: 'button.disabled', alias: 'b' },
      { key: 'b', color: '#040506' },
    ];
    value.after.themes.push({
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'button.default', color: '#111111' },
        { key: 'button.disabled', color: '#222222' },
      ],
    });
    expect(compareDesignTokenStateDistinction(value).diagnostics.map((d) => d.theme)).toEqual([
      'light',
    ]);
  });

  it('does not report previously equal, still distinct, incomplete or cyclic values', () => {
    const value = input();
    value.before.themes[0]!.tokens[3] = { key: 'gray', color: '#123456' };
    value.after.themes[0]!.tokens[1] = { key: 'button.disabled', alias: 'cycle' };
    value.after.themes[0]!.tokens.push({ key: 'cycle', alias: 'button.disabled' });
    expect(compareDesignTokenStateDistinction(value).diagnostics).toEqual([]);
    value.after.themes[0]!.complete = false;
    expect(compareDesignTokenStateDistinction(value).diagnostics).toEqual([]);
  });

  it('is deterministic for reordered input and rejects malformed or ambiguous tokens', () => {
    const value = input();
    const expected = compareDesignTokenStateDistinction(value);
    const reversedPair = {
      ...usagePair,
      first: usagePair.second,
      second: usagePair.first,
    };
    expect(
      compareDesignTokenStateDistinction({
        before: {
          themes: [...value.before.themes]
            .reverse()
            .map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
        },
        after: {
          themes: [...value.after.themes]
            .reverse()
            .map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
        },
        pairs: [reversedPair, ...value.pairs].reverse(),
      }),
    ).toEqual(expected);
    expect(() =>
      compareDesignTokenStateDistinction({
        ...value,
        pairs: [{ ...usagePair, first: { ...usagePair.first, line: 0 } }],
      }),
    ).toThrow();
    const unrelatedUnsupportedColor = input();
    unrelatedUnsupportedColor.after.themes[0]!.tokens.push(
      { key: 'overlay', color: 'rgba(0,0,0,0.5)' },
      { key: 'named', color: 'red' },
      { key: 'translucent-hex', color: '#12345680' },
    );
    expect(compareDesignTokenStateDistinction(unrelatedUnsupportedColor).diagnostics).toHaveLength(
      1,
    );

    const usedUnsupportedColor = input();
    usedUnsupportedColor.after.themes[0]!.tokens = [
      { key: 'button.default', color: '#123456' },
      { key: 'button.disabled', color: '#12345680' },
    ];
    expect(compareDesignTokenStateDistinction(usedUnsupportedColor).diagnostics).toEqual([]);
    expect(() =>
      compareDesignTokenStateDistinction({
        ...value,
        before: {
          themes: [
            { ...value.before.themes[0]!, tokens: [{ key: 'x', alias: 'y', color: '#123456' }] },
          ],
        },
      }),
    ).toThrow('ambiguous token');
  });
});
