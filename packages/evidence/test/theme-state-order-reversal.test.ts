import { describe, expect, it } from 'vitest';
import {
  compareThemeStateOrderReversal,
  type ThemeStateOrderPair,
} from '../src/theme-state-order-reversal.js';

const hoverActivePair: ThemeStateOrderPair = {
  component: 'Button',
  first: { state: 'hover', file: 'src/button.css', line: 12, key: 'button.hover' },
  second: { state: 'active', file: 'src/button.css', line: 18, key: 'button.active' },
  expectedOrder: 'first-lighter',
};

function baseInput() {
  return {
    before: {
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [
            { key: 'button.hover', alias: 'surface.hover' },
            { key: 'surface.hover', color: '#CCCCCC' },
            { key: 'button.active', alias: 'surface.active' },
            { key: 'surface.active', color: '#666666' },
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
            { key: 'button.hover', alias: 'surface.hover' },
            { key: 'surface.hover', color: '#666666' },
            { key: 'button.active', alias: 'surface.active' },
            { key: 'surface.active', color: '#CCCCCC' },
          ],
        },
      ],
    },
    pairs: [hoverActivePair],
  };
}

describe('theme state order reversal', () => {
  it('reports swapped hover and active colors with source locations and static_tool ceiling', () => {
    const result = compareThemeStateOrderReversal(baseInput());
    expect(result.comparatorVersion).toBe('1.0.0');
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe('state-luminance-order-reversed');
    expect(diagnostic.theme).toBe('light');
    expect(diagnostic.themeFile).toBe('light.json');
    expect(diagnostic.component).toBe('Button');
    expect(diagnostic.first).toEqual(hoverActivePair.second);
    expect(diagnostic.second).toEqual(hoverActivePair.first);
    expect(diagnostic.expectedOrder).toBe('first-darker');
    expect(diagnostic.beforeColors).toEqual(['#666666', '#CCCCCC']);
    expect(diagnostic.afterColors).toEqual(['#CCCCCC', '#666666']);
    expect(diagnostic.beforeLuminance[0]).toBeLessThan(diagnostic.beforeLuminance[1]);
    expect(diagnostic.afterLuminance[0]).toBeGreaterThan(diagnostic.afterLuminance[1]);
    expect(diagnostic.evidenceCeiling).toBe('static_tool');
  });

  it('does not report when both colors move together and preserve ordering', () => {
    const value = baseInput();
    value.after.themes[0]!.tokens = [
      { key: 'button.hover', alias: 'surface.hover' },
      { key: 'surface.hover', color: '#EEEEEE' },
      { key: 'button.active', alias: 'surface.active' },
      { key: 'surface.active', color: '#888888' },
    ];
    expect(compareThemeStateOrderReversal(value)).toEqual({
      comparatorVersion: '1.0.0',
      diagnostics: [],
      inconclusive: [],
    });
  });

  it('detects reversal caused by alias retargeting within a single theme', () => {
    const value = baseInput();
    value.after.themes.push({
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'button.hover', color: '#444444' },
        { key: 'button.active', color: '#222222' },
      ],
    });
    value.before.themes.push({
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'button.hover', color: '#555555' },
        { key: 'button.active', color: '#111111' },
      ],
    });
    value.after.themes[0]!.tokens = [
      { key: 'button.hover', alias: 'surface.active' },
      { key: 'surface.hover', color: '#CCCCCC' },
      { key: 'button.active', alias: 'surface.hover' },
      { key: 'surface.active', color: '#666666' },
    ];
    const result = compareThemeStateOrderReversal(value);
    expect(result.diagnostics.map((d) => d.theme)).toEqual(['light']);
    expect(result.inconclusive).toEqual([]);
  });

  it('does not report unchanged pre-existing ordering violations', () => {
    const value = baseInput();
    value.before.themes[0]!.tokens = [
      { key: 'button.hover', color: '#444444' },
      { key: 'button.active', color: '#AAAAAA' },
    ];
    value.after.themes[0]!.tokens = [
      { key: 'button.hover', color: '#333333' },
      { key: 'button.active', color: '#BBBBBB' },
    ];
    expect(compareThemeStateOrderReversal(value)).toEqual({
      comparatorVersion: '1.0.0',
      diagnostics: [],
      inconclusive: [],
    });
  });

  it('treats equal colors and equal relative luminance as inconclusive, not reversed', () => {
    const value = baseInput();
    value.after.themes[0]!.tokens = [
      { key: 'button.hover', color: '#999999FF' },
      { key: 'button.active', color: '#999999' },
    ];
    const result = compareThemeStateOrderReversal(value);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toHaveLength(1);
    expect(result.inconclusive[0]!.reason).toBe('equal-luminance');
  });

  it('treats alias cycles as inconclusive', () => {
    const value = baseInput();
    value.after.themes[0]!.tokens = [
      { key: 'button.hover', alias: 'loop.a' },
      { key: 'loop.a', alias: 'loop.b' },
      { key: 'loop.b', alias: 'loop.a' },
      { key: 'button.active', color: '#222222' },
    ];
    const result = compareThemeStateOrderReversal(value);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toHaveLength(1);
    expect(result.inconclusive[0]!.reason).toBe('alias-cycle');
  });

  it('treats unsupported alpha values on used tokens as inconclusive and ignores unrelated ones', () => {
    const usedAlpha = baseInput();
    usedAlpha.after.themes[0]!.tokens = [
      { key: 'button.hover', color: '#66666680' },
      { key: 'button.active', color: '#CCCCCC' },
    ];
    const alphaResult = compareThemeStateOrderReversal(usedAlpha);
    expect(alphaResult.diagnostics).toEqual([]);
    expect(alphaResult.inconclusive).toHaveLength(1);
    expect(alphaResult.inconclusive[0]!.reason).toBe('unsupported-color');

    const usedRgba = baseInput();
    usedRgba.after.themes[0]!.tokens = [
      { key: 'button.hover', color: 'rgba(102, 102, 102, 0.5)' },
      { key: 'button.active', color: '#CCCCCC' },
    ];
    expect(compareThemeStateOrderReversal(usedRgba).inconclusive[0]!.reason).toBe(
      'unsupported-color',
    );

    const unrelated = baseInput();
    unrelated.after.themes[0]!.tokens.push(
      { key: 'overlay', color: 'rgba(0,0,0,0.5)' },
      { key: 'translucent', color: '#12345680' },
      { key: 'named', color: 'red' },
    );
    expect(compareThemeStateOrderReversal(unrelated).diagnostics).toHaveLength(1);
    expect(compareThemeStateOrderReversal(unrelated).inconclusive).toEqual([]);
  });

  it('treats incomplete themes and missing tokens as inconclusive', () => {
    const incomplete = baseInput();
    incomplete.after.themes[0]!.complete = false;
    const incompleteResult = compareThemeStateOrderReversal(incomplete);
    expect(incompleteResult.diagnostics).toEqual([]);
    expect(incompleteResult.inconclusive[0]!.reason).toBe('incomplete-theme');

    const missing = baseInput();
    missing.after.themes[0]!.tokens = [{ key: 'button.active', color: '#CCCCCC' }];
    const missingResult = compareThemeStateOrderReversal(missing);
    expect(missingResult.diagnostics).toEqual([]);
    expect(missingResult.inconclusive[0]!.reason).toBe('unresolved-token');
  });

  it('accepts opaque 8-digit hex colors ending in FF and is deterministic under reordering', () => {
    const value = baseInput();
    value.before.themes[0]!.tokens[1] = { key: 'surface.hover', color: '#ccccccff' };
    value.after.themes[0]!.tokens[3] = { key: 'surface.active', color: '#ccccccFF' };
    const expected = compareThemeStateOrderReversal(value);
    expect(expected.diagnostics).toHaveLength(1);

    const reversedPair: ThemeStateOrderPair = {
      component: hoverActivePair.component,
      first: hoverActivePair.second,
      second: hoverActivePair.first,
      expectedOrder: 'first-darker',
    };
    const reordered = compareThemeStateOrderReversal({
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
      pairs: [reversedPair, hoverActivePair],
    });
    expect(reordered).toEqual(expected);
  });

  it('rejects malformed input, missing or conflicting expectations, and ambiguous tokens', () => {
    const value = baseInput();
    expect(() =>
      compareThemeStateOrderReversal({
        ...value,
        pairs: [{ ...hoverActivePair, expectedOrder: 'same' as 'first-lighter' }],
      }),
    ).toThrow('invalid expectation');

    expect(() =>
      compareThemeStateOrderReversal({
        ...value,
        pairs: [
          hoverActivePair,
          {
            ...hoverActivePair,
            expectedOrder: 'first-darker',
          },
        ],
      }),
    ).toThrow('conflicting expectation');

    expect(() =>
      compareThemeStateOrderReversal({
        ...value,
        before: {
          themes: [
            {
              ...value.before.themes[0]!,
              tokens: [{ key: 'x', alias: 'y', color: '#123456' }],
            },
          ],
        },
      }),
    ).toThrow('ambiguous token');

    expect(() =>
      compareThemeStateOrderReversal({
        ...value,
        pairs: [{ ...hoverActivePair, first: { ...hoverActivePair.first, line: 0 } }],
      }),
    ).toThrow('invalid line');
  });
});
