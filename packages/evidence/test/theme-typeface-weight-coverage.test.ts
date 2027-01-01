import { describe, expect, it } from 'vitest';
import {
  compareThemeTypefaceWeightCoverage,
  type ThemeTypefaceFace,
  type ThemeTypefaceUsage,
} from '../src/theme-typeface-weight-coverage.js';

const face = (id: string, weights: readonly number[], style = 'normal'): ThemeTypefaceFace => ({
  id,
  file: `${id}.css`,
  line: 1,
  family: 'Review Sans',
  style,
  weights,
});

const usage = (overrides: Partial<ThemeTypefaceUsage> = {}): ThemeTypefaceUsage => ({
  id: 'heading',
  before: {
    theme: 'base',
    file: 'tokens.css',
    line: 4,
    token: 'font.heading',
    family: 'Review Sans',
    style: 'normal',
    weight: 500,
  },
  after: {
    theme: 'base',
    file: 'tokens.css',
    line: 4,
    token: 'font.heading',
    family: 'Review Sans',
    style: 'normal',
    weight: 500,
  },
  ...overrides,
});

const inventory = (faces: readonly ThemeTypefaceFace[]) => ({
  complete: true,
  themes: [{ name: 'base', complete: true, faces }],
});
const input = (
  beforeFaces: readonly ThemeTypefaceFace[],
  afterFaces: readonly ThemeTypefaceFace[],
  usages = [usage()],
) => ({
  before: inventory(beforeFaces),
  after: inventory(afterFaces),
  usages,
});

describe('theme typeface weight coverage', () => {
  it('treats variable range endpoints as inclusive and reports new coverage loss with cause', () => {
    const result = compareThemeTypefaceWeightCoverage(
      input(
        [{ ...face('variable', []), variableRange: [300, 700] }],
        [{ ...face('variable', []), variableRange: [300, 499] }],
      ),
    );
    expect(result.diagnostics).toMatchObject([
      {
        usage: 'heading',
        theme: 'base',
        token: 'font.heading',
        family: 'Review Sans',
        style: 'normal',
        weight: 500,
        changed: [{ kind: 'face', id: 'variable' }],
      },
    ]);
    expect(
      compareThemeTypefaceWeightCoverage(
        input(
          [{ ...face('variable', []), variableRange: [300, 500] }],
          [{ ...face('variable', []), variableRange: [300, 500] }],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports deletion only when the last matching face is removed', () => {
    expect(
      compareThemeTypefaceWeightCoverage(
        input([face('a', [500]), face('b', [500])], [face('b', [500])]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareThemeTypefaceWeightCoverage(
        input([face('a', [500]), face('b', [500])], []),
      ).diagnostics[0]?.changed.map(({ id }) => id),
    ).toEqual(['a', 'b']);
  });

  it('attributes unchanged token usage loss to a face edit', () => {
    expect(
      compareThemeTypefaceWeightCoverage(
        input([face('regular', [400, 500])], [face('regular', [400])]),
      ).diagnostics[0]?.changed,
    ).toEqual([{ kind: 'face', id: 'regular' }]);
  });

  it('evaluates a theme override and never borrows coverage across styles or themes', () => {
    const overridden = usage({
      after: {
        theme: 'dark',
        file: 'tokens.css',
        line: 8,
        token: 'font.heading',
        family: 'Review Sans',
        style: 'normal',
        weight: 600,
      },
    });
    const result = compareThemeTypefaceWeightCoverage({
      before: {
        complete: true,
        themes: [{ name: 'base', complete: true, faces: [face('base-face', [500, 600])] }],
      },
      after: {
        complete: true,
        themes: [
          { name: 'base', complete: true, faces: [face('base-face', [500, 600])] },
          { name: 'dark', complete: true, faces: [face('dark-italic', [600], 'italic')] },
        ],
      },
      usages: [overridden],
    });
    expect(result.diagnostics).toMatchObject([{ theme: 'dark', style: 'normal', weight: 600 }]);
  });

  it('reports a changed token and keeps unresolved family data out of coverage claims', () => {
    const changed = usage({
      after: {
        theme: 'base',
        file: 'tokens.css',
        line: 5,
        token: 'font.heading',
        family: 'Review Sans',
        style: 'normal',
        weight: 700,
      },
    });
    expect(
      compareThemeTypefaceWeightCoverage(
        input([face('regular', [500, 700])], [face('regular', [500])], [changed]),
      ).diagnostics[0]?.changed,
    ).toEqual([
      { kind: 'face', id: 'regular' },
      { kind: 'token', id: 'font.heading' },
    ]);
    const unresolved = usage({
      after: {
        theme: 'base',
        file: 'tokens.css',
        line: 4,
        token: 'font.heading',
        family: null,
        style: 'normal',
        weight: 500,
      },
    });
    expect(
      compareThemeTypefaceWeightCoverage(input([face('regular', [500])], [], [unresolved]))
        .unresolved,
    ).toMatchObject([{ side: 'after', code: 'unresolved-family' }]);
  });
});
