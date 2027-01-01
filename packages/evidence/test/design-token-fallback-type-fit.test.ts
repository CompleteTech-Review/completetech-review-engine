import { describe, expect, it } from 'vitest';
import {
  evaluateDesignTokenFallbackTypeFit,
  type DesignTokenFallbackTypeFitInput,
} from '../src/design-token-fallback-type-fit.js';

const base = (): DesignTokenFallbackTypeFitInput => ({
  themes: [
    {
      name: 'light',
      file: 'light.json',
      complete: true,
      tokens: [
        { key: 'primary', type: 'color' },
        { key: 'bad', type: 'dimension' },
        { key: 'middle', alias: 'terminal' },
        { key: 'terminal', type: 'dimension' },
      ],
    },
    {
      name: 'dark',
      file: 'dark.json',
      complete: true,
      tokens: [
        { key: 'primary', type: 'dimension' },
        { key: 'bad', type: 'color' },
        { key: 'other', type: 'color' },
      ],
    },
  ],
  usages: [
    {
      theme: 'light',
      file: 'view.css',
      line: 2,
      key: 'primary',
      type: 'color',
      fallbacks: [{ key: 'bad', file: 'view.css', line: 2 }],
    },
  ],
});

describe('design token fallback type fit', () => {
  it('does not inspect incompatible fallbacks when the primary fits', () => {
    const result = evaluateDesignTokenFallbackTypeFit(base());
    expect(result.results).toEqual([
      {
        status: 'primary',
        theme: 'light',
        themeFile: 'light.json',
        file: 'view.css',
        line: 2,
        key: 'primary',
        expectedType: 'color',
        selectedKey: 'primary',
        actualType: 'color',
      },
    ]);
  });

  it('selects the first available candidate per theme and reports its type', () => {
    const input = base();
    const usage = input.usages[0]!;
    const themes = input.themes.map((theme) => ({
      ...theme,
      tokens: theme.tokens.filter(
        (token) => token.key !== 'primary' && !(theme.name === 'dark' && token.key === 'bad'),
      ),
    }));
    const result = evaluateDesignTokenFallbackTypeFit({
      themes,
      usages: [
        { ...usage, fallbacks: [...usage.fallbacks, { key: 'other', file: 'view.css', line: 2 }] },
        {
          ...usage,
          theme: 'dark',
          fallbacks: [...usage.fallbacks, { key: 'other', file: 'view.css', line: 2 }],
        },
      ],
    });
    expect(
      result.results.map((item) =>
        item.status === 'fallback-match' || item.status === 'fallback-mismatch'
          ? [item.theme, item.status, item.selectedKey, item.actualType]
          : [item.theme, item.status],
      ),
    ).toEqual([
      ['dark', 'fallback-match', 'other', 'color'],
      ['light', 'fallback-mismatch', 'bad', 'dimension'],
    ]);
  });

  it('resolves a multi-hop fallback alias and identifies the terminal token', () => {
    const input = base();
    const result = evaluateDesignTokenFallbackTypeFit({
      ...input,
      themes: input.themes.map((theme) => ({
        ...theme,
        tokens: theme.tokens.filter((token) => token.key !== 'primary'),
      })),
      usages: [{ ...input.usages[0]!, fallbacks: [{ key: 'middle', file: 'view.css', line: 2 }] }],
    });
    expect(result.results[0]).toMatchObject({
      status: 'fallback-mismatch',
      selectedKey: 'terminal',
      actualType: 'dimension',
    });
  });

  it('reports an unknown terminal type as uncertain instead of treating it as a mismatch', () => {
    const input = base();
    const result = evaluateDesignTokenFallbackTypeFit({
      ...input,
      themes: input.themes.map((theme) => ({
        ...theme,
        tokens: [
          ...theme.tokens.filter((token) => token.key !== 'primary'),
          ...(theme.name === 'light' ? [{ key: 'untyped' }] : []),
        ],
      })),
      usages: [{ ...input.usages[0]!, fallbacks: [{ key: 'untyped', file: 'view.css', line: 2 }] }],
    });
    expect(result.results[0]).toMatchObject({ status: 'uncertain', reason: 'missing-type' });
  });

  it('treats cycles and incomplete inventories as uncertain and sorts independently of input order', () => {
    const input = base();
    const themes = [
      {
        name: 'partial',
        file: 'partial.json',
        complete: false,
        tokens: [
          { key: 'loop', alias: 'again' },
          { key: 'again', alias: 'loop' },
        ],
      },
      {
        name: 'cycle',
        file: 'cycle.json',
        complete: true,
        tokens: [
          { key: 'loop', alias: 'again' },
          { key: 'again', alias: 'loop' },
        ],
      },
      ...input.themes,
    ];
    const usages = [
      {
        theme: 'partial',
        file: 'view.css',
        line: 4,
        key: 'absent',
        type: 'color',
        fallbacks: [{ key: 'unknown', file: 'view.css', line: 4 }],
      },
      {
        theme: 'cycle',
        file: 'view.css',
        line: 5,
        key: 'absent',
        type: 'color',
        fallbacks: [{ key: 'loop', file: 'view.css', line: 5 }],
      },
    ];
    const first = evaluateDesignTokenFallbackTypeFit({ themes, usages });
    expect(first.results.map((item) => item.status)).toEqual(['uncertain', 'uncertain']);
    expect(
      evaluateDesignTokenFallbackTypeFit({
        themes: [...themes].reverse(),
        usages: [...usages].reverse(),
      }),
    ).toEqual(first);
  });
});
