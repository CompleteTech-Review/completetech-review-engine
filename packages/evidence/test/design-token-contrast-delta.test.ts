import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenContrastDelta,
  DESIGN_TOKEN_CONTRAST_DELTA_VERSION,
  type DesignTokenContrastDeltaInput,
} from '../src/design-token-contrast-delta.js';

const color = (r: number, g = r, b = r) => ({ r, g, b });
const input = (): DesignTokenContrastDeltaInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'theme-before.json',
        complete: true,
        tokens: [
          { key: 'ink-alias', alias: 'ink' },
          { key: 'ink', color: color(0) },
          { key: 'paper', color: color(1) },
        ],
      },
    ],
  },
  after: {
    themes: [
      {
        name: 'light',
        file: 'theme-after.json',
        complete: true,
        tokens: [
          { key: 'ink-alias', alias: 'ink' },
          { key: 'ink', color: color(0.5) },
          { key: 'paper', color: color(1) },
        ],
      },
    ],
  },
  usages: [
    {
      theme: 'light',
      file: 'src/card.css',
      line: 8,
      foregroundKey: 'ink-alias',
      backgroundKey: 'paper',
      minimumRatio: 4.5,
    },
  ],
});

describe('design token contrast delta', () => {
  it('uses sRGB luminance, aliases and unrounded ratios to report a newly failing pair', () => {
    const result = compareDesignTokenContrastDelta(input());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_CONTRAST_DELTA_VERSION);
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]).toMatchObject({
      code: 'contrast-regressed',
      beforeRatio: 21,
      afterRatio: expect.any(Number),
      minimumRatio: 4.5,
      before: { foreground: { terminalKey: 'ink' } },
    });
    expect(result.regressions[0]!.afterRatio).toBeLessThan(4.5);
    expect(result.unresolved).toEqual([]);
  });

  it('does not report equal colors, a pair passing exactly at the threshold, or unchanged failures', () => {
    const same = input();
    const tokens = same.after.themes[0]!.tokens;
    const modified: DesignTokenContrastDeltaInput = {
      ...same,
      after: {
        themes: [
          {
            ...same.after.themes[0]!,
            tokens: [tokens[0]!, { key: 'ink', color: color(0) }, tokens[2]!],
          },
        ],
      },
    };
    expect(compareDesignTokenContrastDelta(modified).regressions).toEqual([]);
    const equal: DesignTokenContrastDeltaInput = {
      ...modified,
      before: {
        themes: [
          {
            ...modified.before.themes[0]!,
            tokens: [
              { key: 'ink-alias', alias: 'ink' },
              { key: 'ink', color: color(1) },
              { key: 'paper', color: color(1) },
            ],
          },
        ],
      },
    };
    expect(compareDesignTokenContrastDelta(equal).regressions).toEqual([]);
    const unchangedFailure: DesignTokenContrastDeltaInput = {
      ...input(),
      before: {
        themes: [
          {
            name: 'light',
            file: 'before.json',
            complete: true,
            tokens: [
              { key: 'ink-alias', alias: 'ink' },
              { key: 'ink', color: color(0.5) },
              { key: 'paper', color: color(1) },
            ],
          },
        ],
      },
    };
    expect(compareDesignTokenContrastDelta(unchangedFailure).regressions).toEqual([]);
  });

  it('compares ratios on either side of a near-threshold change without rounding', () => {
    const near = input();
    const srgbAtThreshold = 1.055 * (1.05 / 4.5 - 0.05) ** (1 / 2.4) - 0.055;
    const afterGray = srgbAtThreshold + 0.0001;
    const adjusted: DesignTokenContrastDeltaInput = {
      ...near,
      before: {
        themes: [
          {
            ...near.before.themes[0]!,
            tokens: [
              { key: 'ink-alias', alias: 'ink' },
              { key: 'ink', color: color(srgbAtThreshold - 1e-12) },
              near.before.themes[0]!.tokens[2]!,
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            ...near.after.themes[0]!,
            tokens: [
              { key: 'ink-alias', alias: 'ink' },
              { key: 'ink', color: color(afterGray) },
              near.after.themes[0]!.tokens[2]!,
            ],
          },
        ],
      },
    };
    const result = compareDesignTokenContrastDelta(adjusted);
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]!.beforeRatio).toBeGreaterThanOrEqual(4.5);
    expect(result.regressions[0]!.afterRatio).toBeLessThan(4.5);
  });

  it('keeps theme comparisons scoped and does not compare a regression across different themes', () => {
    const base = input();
    const changed: DesignTokenContrastDeltaInput = {
      ...base,
      usages: [{ ...base.usages[0]!, afterTheme: 'dark' }],
      after: {
        themes: [
          ...base.after.themes,
          {
            ...base.after.themes[0]!,
            name: 'dark',
            file: 'dark.json',
            tokens: [
              { key: 'ink-alias', alias: 'ink' },
              { key: 'ink', color: color(0) },
              { key: 'paper', color: color(1) },
            ],
          },
        ],
      },
    };
    expect(compareDesignTokenContrastDelta(changed).regressions).toEqual([]);
  });

  it('preserves unknown status for missing pair members, alpha, gradients, aliases and incomplete snapshots', () => {
    const base = input();
    const after = {
      themes: [
        {
          ...base.after.themes[0]!,
          tokens: [
            { key: 'ink-alias', alias: 'missing' },
            { key: 'ink', color: { ...color(0.5), a: 0.5 } },
            { key: 'paper', gradient: true },
          ],
        },
      ],
    };
    const usages = [
      { ...base.usages[0]!, foregroundKey: 'missing' },
      { ...base.usages[0]!, line: 9, foregroundKey: 'ink' },
      { ...base.usages[0]!, line: 10, backgroundKey: 'paper' },
    ];
    const result = compareDesignTokenContrastDelta({ ...base, after, usages });
    expect(result.regressions).toEqual([]);
    expect(
      result.unresolved.filter((x) => x.side === 'after').map((x) => [x.role, x.code]),
    ).toEqual([
      ['foreground', 'missing-reference'],
      ['background', 'gradient'],
      ['foreground', 'missing-reference'],
      ['background', 'gradient'],
      ['foreground', 'alpha'],
      ['background', 'gradient'],
    ]);
    const incomplete = { ...base.after, themes: [{ ...base.after.themes[0]!, complete: false }] };
    expect(
      compareDesignTokenContrastDelta({ ...base, after: incomplete }).unresolved.map((x) => x.code),
    ).toEqual(['incomplete-theme', 'incomplete-theme']);
  });
});
