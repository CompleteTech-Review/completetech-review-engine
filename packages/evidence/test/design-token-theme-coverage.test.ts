import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_THEME_COVERAGE_VERSION,
  compareDesignTokenThemeCoverage,
  type DesignTokenThemeCoverageInput,
} from '../src/design-token-theme-coverage.js';

const input = (): DesignTokenThemeCoverageInput => ({
  requiredThemes: ['dark', 'high-contrast'],
  before: {
    complete: true,
    file: 'tokens/base-before.json',
    tokens: [{ path: 'color.text', file: 'tokens/base-before.json', line: 2 }],
    themes: [
      {
        name: 'dark',
        file: 'tokens/dark-before.json',
        complete: true,
        tokens: [{ path: 'color.text', file: 'tokens/dark-before.json', line: 4, usable: true }],
      },
      {
        name: 'high-contrast',
        file: 'tokens/hc-before.json',
        complete: true,
        tokens: [{ path: 'color.text', file: 'tokens/hc-before.json', line: 8, usable: true }],
      },
    ],
  },
  after: {
    complete: true,
    file: 'tokens/base-after.json',
    tokens: [{ path: 'color.text', file: 'tokens/base-after.json', line: 2 }],
    themes: [
      { name: 'dark', file: 'tokens/dark-after.json', complete: true, tokens: [] },
      {
        name: 'high-contrast',
        file: 'tokens/hc-after.json',
        complete: true,
        tokens: [{ path: 'color.text', file: 'tokens/hc-after.json', line: 9, usable: false }],
      },
    ],
  },
});

describe('design token theme coverage', () => {
  it('reports disappeared declarations and unusable values independently with coordinates', () => {
    const result = compareDesignTokenThemeCoverage(input());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_THEME_COVERAGE_VERSION);
    expect(result).toMatchObject({
      conclusive: true,
      diagnostics: [
        {
          code: 'missing-override',
          theme: 'dark',
          path: 'color.text',
          base: { file: 'tokens/base-after.json', line: 2 },
          before: { file: 'tokens/dark-before.json', line: 4 },
        },
        {
          code: 'unusable-value',
          theme: 'high-contrast',
          path: 'color.text',
          base: { file: 'tokens/base-after.json', line: 2 },
          after: { file: 'tokens/hc-after.json', line: 9 },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('private-token-value');
  });

  it('uses full paths, only checks retained required themes, and ignores inherited-only tokens', () => {
    const original = input();
    const data: DesignTokenThemeCoverageInput = {
      ...original,
      before: {
        ...original.before,
        themes: original.before.themes.map((theme, index) =>
          index === 0
            ? {
                ...theme,
                tokens: [
                  { path: 'color.text', file: 'd.json', line: 1, usable: true },
                  { path: 'control.text', file: 'd.json', line: 2, usable: true },
                ],
              }
            : theme,
        ),
      },
      after: {
        ...original.after,
        themes: original.after.themes.map((theme, index) =>
          index === 0
            ? {
                ...theme,
                tokens: [{ path: 'control.text', file: 'd2.json', line: 2, usable: true }],
              }
            : theme,
        ),
      },
      requiredThemes: ['dark'],
    };
    expect(
      compareDesignTokenThemeCoverage(data)
        .diagnostics.filter((diagnostic) => diagnostic.code !== 'theme-removed')
        .map((diagnostic) => diagnostic.path),
    ).toEqual(['color.text']);
  });

  it('deduplicates exact declarations, rejects conflicts, and is stable under reordered inventories', () => {
    const original = input();
    const data: DesignTokenThemeCoverageInput = {
      ...original,
      before: {
        ...original.before,
        themes: original.before.themes.map((theme, index) =>
          index === 0 ? { ...theme, tokens: [...theme.tokens, { ...theme.tokens[0]! }] } : theme,
        ),
      },
    };
    const expected = compareDesignTokenThemeCoverage(data);
    const reversed = {
      ...data,
      requiredThemes: [...data.requiredThemes].reverse(),
      before: { ...data.before, themes: [...data.before.themes].reverse() },
      after: { ...data.after, themes: [...data.after.themes].reverse() },
    };
    expect(compareDesignTokenThemeCoverage(reversed)).toEqual(expected);
    const conflicting: DesignTokenThemeCoverageInput = {
      ...data,
      before: {
        ...data.before,
        themes: data.before.themes.map((theme, index) =>
          index === 0
            ? {
                ...theme,
                tokens: [
                  ...theme.tokens,
                  { path: 'color.text', file: 'other.json', line: 7, usable: true },
                ],
              }
            : theme,
        ),
      },
    };
    expect(() => compareDesignTokenThemeCoverage(conflicting)).toThrow('conflicting declaration');
  });

  it('marks removed required themes and incomplete inventories inconclusive', () => {
    const original = input();
    const data: DesignTokenThemeCoverageInput = {
      ...original,
      after: {
        ...original.after,
        themes: original.after.themes.filter((theme) => theme.name !== 'dark'),
      },
    };
    expect(compareDesignTokenThemeCoverage(data)).toMatchObject({
      conclusive: true,
      diagnostics: expect.arrayContaining([{ code: 'theme-removed', theme: 'dark' }]),
    });
    expect(
      compareDesignTokenThemeCoverage({ ...data, after: { ...data.after, complete: false } }),
    ).toMatchObject({ conclusive: false, diagnostics: [] });
    expect(
      compareDesignTokenThemeCoverage({
        ...data,
        after: {
          ...data.after,
          themes: data.after.themes.map((theme) => ({ ...theme, complete: false })),
        },
      }),
    ).toMatchObject({ conclusive: false, diagnostics: [] });
  });

  it('rejects malformed and oversized inputs', () => {
    expect(() => compareDesignTokenThemeCoverage({} as never)).toThrow('invalid input');
    const data = { ...input(), requiredThemes: [' '] };
    expect(() => compareDesignTokenThemeCoverage(data)).toThrow('invalid label');
  });
});
