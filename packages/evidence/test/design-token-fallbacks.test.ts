import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_FALLBACKS_VERSION,
  evaluateDesignTokenFallbacks,
  type DesignTokenFallbackInput,
} from '../src/design-token-fallbacks.js';

const input = (): DesignTokenFallbackInput => ({
  themes: [
    {
      name: 'light',
      file: 'themes/light.json',
      complete: true,
      tokens: [
        { key: 'text', alias: 'ink' },
        { key: 'ink' },
        { key: 'fallback' },
        { key: 'loop', alias: 'other' },
        { key: 'other', alias: 'loop' },
      ],
    },
    {
      name: 'dark',
      file: 'themes/dark.json',
      complete: true,
      tokens: [{ key: 'text' }, { key: 'darkFallback' }],
    },
    { name: 'partial', file: 'themes/partial.json', complete: false, tokens: [] },
  ],
  usages: [
    {
      theme: 'light',
      file: 'src/view.css',
      line: 2,
      key: 'text',
      fallbacks: [{ kind: 'reference', key: 'fallback', file: 'src/view.css', line: 2 }],
    },
    {
      theme: 'light',
      file: 'src/view.css',
      line: 3,
      key: 'missing',
      fallbacks: [
        { kind: 'reference', key: 'loop', file: 'src/view.css', line: 3 },
        { kind: 'reference', key: 'fallback', file: 'src/view.css', line: 3 },
      ],
    },
    {
      theme: 'light',
      file: 'src/view.css',
      line: 4,
      key: 'missing',
      fallbacks: [{ kind: 'literal', file: 'src/view.css', line: 4, value: '#secret-value' }],
    },
    {
      theme: 'light',
      file: 'src/view.css',
      line: 5,
      key: 'missing',
      fallbacks: [{ kind: 'reference', key: 'alsoMissing', file: 'src/view.css', line: 5 }],
    },
    {
      theme: 'partial',
      file: 'src/view.css',
      line: 6,
      key: 'missing',
      fallbacks: [{ kind: 'reference', key: 'fallback', file: 'src/view.css', line: 6 }],
    },
    {
      theme: 'dark',
      file: 'src/view.css',
      line: 7,
      key: 'missing',
      fallbacks: [{ kind: 'reference', key: 'darkFallback', file: 'src/view.css', line: 7 }],
    },
    {
      theme: 'light',
      file: 'src/view.css',
      line: 8,
      key: 'missing',
      fallbacks: [{ kind: 'unsupported', file: 'src/view.css', line: 8 }],
    },
  ],
});

describe('design token fallbacks', () => {
  it('resolves primary aliases, first usable candidate and literals without exposing literal values', () => {
    const result = evaluateDesignTokenFallbacks(input());
    expect(result.evaluatorVersion).toBe(DESIGN_TOKEN_FALLBACKS_VERSION);
    expect(result.results).toEqual([
      {
        status: 'fallback',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/view.css',
        line: 7,
        key: 'missing',
        fallbackIndex: 0,
        sourceFile: 'src/view.css',
        sourceLine: 7,
        reference: 'darkFallback',
      },
      {
        status: 'primary',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/view.css',
        line: 2,
        key: 'text',
      },
      {
        status: 'fallback',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/view.css',
        line: 3,
        key: 'missing',
        fallbackIndex: 1,
        sourceFile: 'src/view.css',
        sourceLine: 3,
        reference: 'fallback',
      },
      {
        status: 'literal-fallback',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/view.css',
        line: 4,
        key: 'missing',
        fallbackIndex: 0,
        sourceFile: 'src/view.css',
        sourceLine: 4,
      },
      {
        status: 'exhausted',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/view.css',
        line: 5,
        key: 'missing',
      },
      {
        status: 'uncertain',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/view.css',
        line: 8,
        fallbackIndex: 0,
        sourceFile: 'src/view.css',
        sourceLine: 8,
        key: 'missing',
      },
      {
        status: 'uncertain',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/view.css',
        line: 6,
        key: 'missing',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('#secret-value');
  });

  it('keeps repeated locations and sorts deterministically while deduplicating exact usages', () => {
    const original = input();
    const usage = original.usages[0]!;
    const modified = { ...original, usages: [...original.usages, usage, { ...usage, line: 20 }] };
    const result = evaluateDesignTokenFallbacks(modified);
    expect(result.results.filter((item) => item.key === 'text')).toHaveLength(2);
    expect(
      evaluateDesignTokenFallbacks({
        ...modified,
        themes: [...modified.themes].reverse(),
        usages: [...modified.usages].reverse(),
      }),
    ).toEqual(result);
  });

  it('treats unknown themes and incomplete primary resolution conservatively', () => {
    const base = input();
    const unknownTheme = {
      theme: 'absent',
      file: 'src/a.css',
      line: 1,
      key: 'x',
      fallbacks: [{ kind: 'literal' as const, file: 'src/a.css', line: 1, value: 'hidden' }],
    };
    const uncertainThenGood = {
      theme: 'partial',
      file: 'src/a.css',
      line: 2,
      key: 'missing',
      fallbacks: [
        { kind: 'reference' as const, key: 'notKnown', file: 'src/a.css', line: 2 },
        { kind: 'reference' as const, key: 'fallback', file: 'src/a.css', line: 2 },
      ],
    };
    expect(
      evaluateDesignTokenFallbacks({ ...base, usages: [unknownTheme, uncertainThenGood] }).results,
    ).toEqual([
      { status: 'uncertain', theme: 'absent', file: 'src/a.css', line: 1, key: 'x' },
      {
        status: 'uncertain',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 2,
        key: 'missing',
      },
    ]);
  });

  it('rejects malformed and overlong chains', () => {
    const base = input();
    expect(() =>
      evaluateDesignTokenFallbacks({
        ...base,
        usages: [
          { ...base.usages[0]!, fallbacks: [{ kind: 'reference', key: ' ', file: 'x', line: 0 }] },
        ],
      }),
    ).toThrow();
    expect(() =>
      evaluateDesignTokenFallbacks({
        ...base,
        usages: [
          {
            ...base.usages[0]!,
            fallbacks: new Array(1001).fill({ kind: 'literal', file: 'x', line: 1 }),
          },
        ],
      }),
    ).toThrow('resource limit');
  });
});
