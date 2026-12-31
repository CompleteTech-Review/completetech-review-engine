import { describe, expect, it } from 'vitest';
import {
  THEME_SCALE_PARITY_LIMITS,
  THEME_SCALE_PARITY_VERSION,
  detectThemeScaleParityDrift,
  type ThemeScaleParityInput,
} from '../src/theme-scale-parity.js';

const loc = (file: string, line: number) => ({ file, line });

function multiThemeSpacingInput(): ThemeScaleParityInput {
  return {
    referenceTheme: 'light',
    before: {
      scales: [
        {
          name: 'spacing',
          tokens: ['space.sm', 'space.md', 'space.lg', 'space.xl'],
          location: loc('scales/spacing.json', 2),
        },
      ],
      themes: [
        {
          name: 'light',
          file: 'themes/light.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 4, unit: 'px', location: loc('themes/light.json', 2) },
            { key: 'space.md', value: 8, unit: 'px', location: loc('themes/light.json', 3) },
            { key: 'space.lg', value: 16, unit: 'px', location: loc('themes/light.json', 4) },
            { key: 'space.xl', value: 24, unit: 'px', location: loc('themes/light.json', 5) },
          ],
        },
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 6, unit: 'px', location: loc('themes/dark.json', 2) },
            { key: 'space.md', value: 12, unit: 'px', location: loc('themes/dark.json', 3) },
            { key: 'space.lg', value: 20, unit: 'px', location: loc('themes/dark.json', 4) },
            { key: 'space.xl', value: 32, unit: 'px', location: loc('themes/dark.json', 5) },
          ],
        },
        {
          name: 'compact',
          file: 'themes/compact.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 2, unit: 'px', location: loc('themes/compact.json', 2) },
            { key: 'space.md', value: 4, unit: 'px', location: loc('themes/compact.json', 3) },
            { key: 'space.lg', value: 8, unit: 'px', location: loc('themes/compact.json', 4) },
            { key: 'space.xl', value: 12, unit: 'px', location: loc('themes/compact.json', 5) },
          ],
        },
      ],
    },
    after: {
      scales: [
        {
          name: 'spacing',
          tokens: ['space.sm', 'space.md', 'space.lg', 'space.xl'],
          location: loc('scales/spacing-v2.json', 2),
        },
      ],
      themes: [
        {
          name: 'light',
          file: 'themes/light-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 4, unit: 'px', location: loc('themes/light-v2.json', 2) },
            { key: 'space.md', value: 8, unit: 'px', location: loc('themes/light-v2.json', 3) },
            { key: 'space.lg', value: 16, unit: 'px', location: loc('themes/light-v2.json', 4) },
            { key: 'space.xl', value: 24, unit: 'px', location: loc('themes/light-v2.json', 5) },
          ],
        },
        {
          // Single reversed pair: space.md > space.lg
          name: 'dark',
          file: 'themes/dark-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 6, unit: 'px', location: loc('themes/dark-v2.json', 2) },
            { key: 'space.md', value: 22, unit: 'px', location: loc('themes/dark-v2.json', 3) },
            { key: 'space.lg', value: 18, unit: 'px', location: loc('themes/dark-v2.json', 4) },
            { key: 'space.xl', value: 32, unit: 'px', location: loc('themes/dark-v2.json', 5) },
          ],
        },
        {
          // Different magnitudes preserving order: no mismatch
          name: 'compact',
          file: 'themes/compact-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 1, unit: 'px', location: loc('themes/compact-v2.json', 2) },
            { key: 'space.md', value: 3, unit: 'px', location: loc('themes/compact-v2.json', 3) },
            { key: 'space.lg', value: 10, unit: 'px', location: loc('themes/compact-v2.json', 4) },
            { key: 'space.xl', value: 14, unit: 'px', location: loc('themes/compact-v2.json', 5) },
          ],
        },
      ],
    },
  };
}

describe('theme scale parity', () => {
  it('flags a single reversed pair against the reference theme while keeping different magnitudes clean', () => {
    const result = detectThemeScaleParityDrift(multiThemeSpacingInput());
    expect(result.comparatorVersion).toBe(THEME_SCALE_PARITY_VERSION);
    expect(result.unassessed).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.omittedMismatches).toBe(0);
    expect(result.omittedUnassessed).toBe(0);
    expect(result.mismatches).toEqual([
      {
        code: 'theme-scale-order-mismatch',
        kind: 'reversed',
        scale: 'spacing',
        referenceTheme: 'light',
        theme: 'dark',
        lowerKey: 'space.md',
        upperKey: 'space.lg',
        scaleLocation: {
          before: loc('scales/spacing.json', 2),
          after: loc('scales/spacing-v2.json', 2),
        },
        before: {
          reference: {
            lower: {
              key: 'space.md',
              terminalKey: 'space.md',
              value: 8,
              unit: 'px',
              location: loc('themes/light.json', 3),
            },
            upper: {
              key: 'space.lg',
              terminalKey: 'space.lg',
              value: 16,
              unit: 'px',
              location: loc('themes/light.json', 4),
            },
            relation: 'lt',
            delta: 8,
          },
          theme: {
            lower: {
              key: 'space.md',
              terminalKey: 'space.md',
              value: 12,
              unit: 'px',
              location: loc('themes/dark.json', 3),
            },
            upper: {
              key: 'space.lg',
              terminalKey: 'space.lg',
              value: 20,
              unit: 'px',
              location: loc('themes/dark.json', 4),
            },
            relation: 'lt',
            delta: 8,
          },
        },
        after: {
          reference: {
            lower: {
              key: 'space.md',
              terminalKey: 'space.md',
              value: 8,
              unit: 'px',
              location: loc('themes/light-v2.json', 3),
            },
            upper: {
              key: 'space.lg',
              terminalKey: 'space.lg',
              value: 16,
              unit: 'px',
              location: loc('themes/light-v2.json', 4),
            },
            relation: 'lt',
            delta: 8,
          },
          theme: {
            lower: {
              key: 'space.md',
              terminalKey: 'space.md',
              value: 22,
              unit: 'px',
              location: loc('themes/dark-v2.json', 3),
            },
            upper: {
              key: 'space.lg',
              terminalKey: 'space.lg',
              value: 18,
              unit: 'px',
              location: loc('themes/dark-v2.json', 4),
            },
            relation: 'gt',
            delta: -4,
          },
        },
      },
    ]);
  });

  it('keeps coordinated reordering across all themes clean', () => {
    const result = detectThemeScaleParityDrift({
      referenceTheme: 'light',
      before: {
        scales: [
          {
            name: 'elevation',
            tokens: ['z.base', 'z.card', 'z.modal'],
            location: loc('scales/elevation.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'z.base', value: 1, unit: 'layer', location: loc('light.json', 1) },
              { key: 'z.card', value: 2, unit: 'layer', location: loc('light.json', 2) },
              { key: 'z.modal', value: 3, unit: 'layer', location: loc('light.json', 3) },
            ],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'z.base', value: 10, unit: 'layer', location: loc('dark.json', 1) },
              { key: 'z.card', value: 20, unit: 'layer', location: loc('dark.json', 2) },
              { key: 'z.modal', value: 30, unit: 'layer', location: loc('dark.json', 3) },
            ],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'elevation',
            tokens: ['z.base', 'z.card', 'z.modal'],
            location: loc('scales/elevation-v2.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light-v2.json',
            complete: true,
            tokens: [
              { key: 'z.base', value: 1, unit: 'layer', location: loc('light-v2.json', 1) },
              { key: 'z.card', value: 5, unit: 'layer', location: loc('light-v2.json', 2) },
              { key: 'z.modal', value: 3, unit: 'layer', location: loc('light-v2.json', 3) },
            ],
          },
          {
            name: 'dark',
            file: 'dark-v2.json',
            complete: true,
            tokens: [
              { key: 'z.base', value: 10, unit: 'layer', location: loc('dark-v2.json', 1) },
              { key: 'z.card', value: 50, unit: 'layer', location: loc('dark-v2.json', 2) },
              { key: 'z.modal', value: 30, unit: 'layer', location: loc('dark-v2.json', 3) },
            ],
          },
        ],
      },
    });

    expect(result.unassessed).toEqual([]);
    expect(result.mismatches).toEqual([]);
  });

  it('detects collapse to equality and divergence from equal reference steps while ignoring pre-existing divergence', () => {
    const result = detectThemeScaleParityDrift({
      referenceTheme: 'light',
      before: {
        scales: [
          {
            name: 'radii',
            tokens: ['r.1', 'r.2', 'r.3', 'r.4'],
            location: loc('scales/radii.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'r.1', value: 2, unit: 'px', location: loc('light.json', 1) },
              { key: 'r.2', value: 4, unit: 'px', location: loc('light.json', 2) },
              { key: 'r.3', value: 4, unit: 'px', location: loc('light.json', 3) },
              { key: 'r.4', value: 8, unit: 'px', location: loc('light.json', 4) },
            ],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'r.1', value: 2, unit: 'px', location: loc('dark.json', 1) },
              { key: 'r.2', value: 6, unit: 'px', location: loc('dark.json', 2) },
              { key: 'r.3', value: 6, unit: 'px', location: loc('dark.json', 3) },
              // Already diverged before (6 > 4 while light is 4 < 8): must be ignored.
              { key: 'r.4', value: 4, unit: 'px', location: loc('dark.json', 4) },
            ],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'radii',
            tokens: ['r.1', 'r.2', 'r.3', 'r.4'],
            location: loc('scales/radii-v2.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light-v2.json',
            complete: true,
            tokens: [
              { key: 'r.1', value: 2, unit: 'px', location: loc('light-v2.json', 1) },
              { key: 'r.2', value: 4, unit: 'px', location: loc('light-v2.json', 2) },
              { key: 'r.3', value: 4, unit: 'px', location: loc('light-v2.json', 3) },
              { key: 'r.4', value: 8, unit: 'px', location: loc('light-v2.json', 4) },
            ],
          },
          {
            name: 'dark',
            file: 'dark-v2.json',
            complete: true,
            tokens: [
              // r.1 === r.2 (collapse to equality)
              { key: 'r.1', value: 6, unit: 'px', location: loc('dark-v2.json', 1) },
              { key: 'r.2', value: 6, unit: 'px', location: loc('dark-v2.json', 2) },
              // r.2 < r.3 (diverged from equal reference)
              { key: 'r.3', value: 10, unit: 'px', location: loc('dark-v2.json', 3) },
              // still diverged from before
              { key: 'r.4', value: 2, unit: 'px', location: loc('dark-v2.json', 4) },
            ],
          },
        ],
      },
    });

    expect(result.unassessed).toEqual([]);
    expect(result.mismatches.map((m) => [m.lowerKey, m.upperKey, m.kind])).toEqual([
      ['r.1', 'r.2', 'equal'],
      ['r.2', 'r.3', 'diverged'],
    ]);
  });

  it('distinguishes missing tokens, unresolved aliases, missing units, incompatible units, changed scales and incomplete themes from mismatches', () => {
    const result = detectThemeScaleParityDrift({
      referenceTheme: 'light',
      before: {
        scales: [
          {
            name: 'alias-scale',
            tokens: ['a.low', 'a.high'],
            location: loc('scales.json', 1),
          },
          {
            name: 'missing-token-scale',
            tokens: ['m.1', 'm.2'],
            location: loc('scales.json', 4),
          },
          {
            name: 'bad-scale',
            tokens: ['u.px', 'u.rem', 'no.unit', 'dangling', 'cyc1'],
            location: loc('scales.json', 7),
          },
          {
            name: 'reordered-scale',
            tokens: ['x.1', 'x.2'],
            location: loc('scales.json', 10),
          },
          {
            name: 'removed-scale',
            tokens: ['r.1', 'r.2'],
            location: loc('scales.json', 13),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('light.json', 1) },
              { key: 'raw.low', value: 4, unit: 'px', location: loc('light.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('light.json', 3) },
              { key: 'm.1', value: 4, unit: 'px', location: loc('light.json', 4) },
              { key: 'm.2', value: 8, unit: 'px', location: loc('light.json', 5) },
              { key: 'u.px', value: 8, unit: 'px', location: loc('light.json', 6) },
              { key: 'u.rem', value: 1, unit: 'rem', location: loc('light.json', 7) },
              { key: 'no.unit', value: 16, location: loc('light.json', 8) },
              { key: 'dangling', alias: 'ghost', location: loc('light.json', 9) },
              { key: 'cyc1', alias: 'cyc2', location: loc('light.json', 10) },
              { key: 'cyc2', alias: 'cyc1', location: loc('light.json', 11) },
            ],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('dark.json', 1) },
              { key: 'raw.low', value: 4, unit: 'px', location: loc('dark.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('dark.json', 3) },
              // m.2 is intentionally missing in dark theme
              { key: 'm.1', value: 4, unit: 'px', location: loc('dark.json', 4) },
            ],
          },
          {
            name: 'partial',
            file: 'partial.json',
            complete: false,
            tokens: [],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'alias-scale',
            tokens: ['a.low', 'a.high'],
            location: loc('scales-v2.json', 1),
          },
          {
            name: 'missing-token-scale',
            tokens: ['m.1', 'm.2'],
            location: loc('scales-v2.json', 4),
          },
          {
            name: 'bad-scale',
            tokens: ['u.px', 'u.rem', 'no.unit', 'dangling', 'cyc1'],
            location: loc('scales-v2.json', 7),
          },
          {
            name: 'reordered-scale',
            tokens: ['x.2', 'x.1'],
            location: loc('scales-v2.json', 10),
          },
          {
            name: 'added-scale',
            tokens: ['n.1', 'n.2'],
            location: loc('scales-v2.json', 16),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light-v2.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('light-v2.json', 1) },
              { key: 'raw.low', value: 4, unit: 'px', location: loc('light-v2.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('light-v2.json', 3) },
              { key: 'm.1', value: 4, unit: 'px', location: loc('light-v2.json', 4) },
              { key: 'm.2', value: 8, unit: 'px', location: loc('light-v2.json', 5) },
              { key: 'u.px', value: 10, unit: 'px', location: loc('light-v2.json', 6) },
              { key: 'u.rem', value: 0.5, unit: 'rem', location: loc('light-v2.json', 7) },
              { key: 'no.unit', value: 16, unit: 'px', location: loc('light-v2.json', 8) },
              { key: 'dangling', alias: 'ghost', location: loc('light-v2.json', 9) },
              { key: 'cyc1', alias: 'cyc2', location: loc('light-v2.json', 10) },
              { key: 'cyc2', alias: 'cyc1', location: loc('light-v2.json', 11) },
            ],
          },
          {
            name: 'dark',
            file: 'dark-v2.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('dark-v2.json', 1) },
              { key: 'raw.low', value: 16, unit: 'px', location: loc('dark-v2.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('dark-v2.json', 3) },
              { key: 'm.1', value: 4, unit: 'px', location: loc('dark-v2.json', 4) },
            ],
          },
          {
            name: 'partial',
            file: 'partial-v2.json',
            complete: true,
            tokens: [],
          },
        ],
      },
    });

    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]?.scale).toBe('alias-scale');
    expect(result.mismatches[0]?.before.theme.lower.terminalKey).toBe('raw.low');
    expect(result.mismatches[0]?.after.theme.lower.terminalKey).toBe('raw.low');

    const codes = new Set(result.unassessed.map((u) => u.code));
    expect(codes).toEqual(
      new Set([
        'changed-scale-definition',
        'incomplete-theme',
        'missing-token',
        'incompatible-units',
        'missing-unit',
        'unresolved-alias',
      ]),
    );
  });

  it('reports missing-reference-theme when the designated reference theme is absent or incomplete', () => {
    const base = multiThemeSpacingInput();
    const result = detectThemeScaleParityDrift({
      ...base,
      referenceTheme: 'missing-ref',
    });

    expect(result.mismatches).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'missing-reference-theme',
        scale: 'spacing',
        theme: 'missing-ref',
        side: 'both',
      },
    ]);
  });

  it('allows consistent different units across themes without unit conversion', () => {
    const result = detectThemeScaleParityDrift({
      referenceTheme: 'light',
      before: {
        scales: [
          {
            name: 'font-size',
            tokens: ['text.sm', 'text.lg'],
            location: loc('scales/type.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [
              { key: 'text.sm', value: 12, unit: 'px', location: loc('light.json', 1) },
              { key: 'text.lg', value: 18, unit: 'px', location: loc('light.json', 2) },
            ],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'text.sm', value: 0.75, unit: 'rem', location: loc('dark.json', 1) },
              { key: 'text.lg', value: 1.125, unit: 'rem', location: loc('dark.json', 2) },
            ],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'font-size',
            tokens: ['text.sm', 'text.lg'],
            location: loc('scales/type-v2.json', 1),
          },
        ],
        themes: [
          {
            name: 'light',
            file: 'light-v2.json',
            complete: true,
            tokens: [
              { key: 'text.sm', value: 12, unit: 'px', location: loc('light-v2.json', 1) },
              { key: 'text.lg', value: 18, unit: 'px', location: loc('light-v2.json', 2) },
            ],
          },
          {
            name: 'dark',
            file: 'dark-v2.json',
            complete: true,
            tokens: [
              { key: 'text.sm', value: 1.25, unit: 'rem', location: loc('dark-v2.json', 1) },
              { key: 'text.lg', value: 1.0, unit: 'rem', location: loc('dark-v2.json', 2) },
            ],
          },
        ],
      },
    });

    expect(result.unassessed).toEqual([]);
    expect(result.mismatches).toHaveLength(1);
    expect(result.mismatches[0]?.kind).toBe('reversed');
    expect(result.mismatches[0]?.after.reference.lower.unit).toBe('px');
    expect(result.mismatches[0]?.after.theme.lower.unit).toBe('rem');
  });

  it('produces deterministic results under reordered input and does not mutate input', () => {
    const original = multiThemeSpacingInput();
    const snapshot = structuredClone(original);
    const reordered: ThemeScaleParityInput = {
      referenceTheme: original.referenceTheme,
      before: {
        scales: [...original.before.scales].reverse(),
        themes: [...original.before.themes].reverse().map((theme) => ({
          ...theme,
          tokens: [...theme.tokens].reverse(),
        })),
      },
      after: {
        scales: [...original.after.scales].reverse(),
        themes: [...original.after.themes].reverse().map((theme) => ({
          ...theme,
          tokens: [...theme.tokens].reverse(),
        })),
      },
    };

    const resultA = detectThemeScaleParityDrift(original);
    const resultB = detectThemeScaleParityDrift(reordered);
    expect(resultB).toEqual(resultA);
    expect(original).toEqual(snapshot);
  });

  it('rejects invalid reference theme, duplicates and non-finite values', () => {
    const base = multiThemeSpacingInput();
    expect(() => detectThemeScaleParityDrift({ ...base, referenceTheme: '   ' })).toThrow(
      'invalid label',
    );
    expect(() =>
      detectThemeScaleParityDrift({
        ...base,
        before: { ...base.before, scales: [...base.before.scales, base.before.scales[0]!] },
      }),
    ).toThrow('duplicate scale');
    expect(() =>
      detectThemeScaleParityDrift({
        ...base,
        before: {
          ...base.before,
          scales: [
            {
              name: 'spacing',
              tokens: ['space.sm', 'space.sm'],
              location: loc('scales/spacing.json', 2),
            },
          ],
        },
      }),
    ).toThrow('duplicate scale token');
    expect(() =>
      detectThemeScaleParityDrift({
        ...base,
        after: { ...base.after, themes: [...base.after.themes, base.after.themes[0]!] },
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      detectThemeScaleParityDrift({
        ...base,
        after: {
          ...base.after,
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [
                {
                  key: 'space.sm',
                  value: Number.NaN,
                  unit: 'px',
                  location: loc('themes/light-v2.json', 2),
                },
              ],
            },
          ],
        },
      }),
    ).toThrow('invalid dimension value');
  });

  it('enforces input size limits and bounds output deterministically', () => {
    const tooManyScales = Array.from(
      { length: THEME_SCALE_PARITY_LIMITS.maxScalesPerRevision + 1 },
      (_, i) => ({
        name: `s${i}`,
        tokens: ['a', 'b'],
        location: loc('scales.json', i + 1),
      }),
    );
    expect(() =>
      detectThemeScaleParityDrift({
        referenceTheme: 'ref',
        before: { scales: tooManyScales, themes: [] },
        after: { scales: [], themes: [] },
      }),
    ).toThrow('resource limit');

    // Produce > maxOutputMismatches mismatches (25 scales * 45 pairs = 1125 mismatches).
    const pairCount = 46;
    const tokenKeys = Array.from({ length: pairCount }, (_, i) => `k${String(i).padStart(2, '0')}`);
    const scales = Array.from({ length: 25 }, (_, s) => ({
      name: `scale-${String(s).padStart(2, '0')}`,
      tokens: tokenKeys,
      location: loc('scales.json', s + 1),
    }));
    const ascending = tokenKeys.map((key, i) => ({
      key,
      value: i + 1,
      unit: 'px',
      location: loc('before.json', i + 1),
    }));
    const descending = tokenKeys.map((key, i) => ({
      key,
      value: pairCount - i,
      unit: 'px',
      location: loc('after.json', i + 1),
    }));

    const capped = detectThemeScaleParityDrift({
      referenceTheme: 'ref',
      before: {
        scales,
        themes: [
          { name: 'ref', file: 'ref.json', complete: true, tokens: ascending },
          { name: 'alt', file: 'alt.json', complete: true, tokens: ascending },
        ],
      },
      after: {
        scales,
        themes: [
          { name: 'ref', file: 'ref-v2.json', complete: true, tokens: ascending },
          { name: 'alt', file: 'alt-v2.json', complete: true, tokens: descending },
        ],
      },
    });
    const expectedTotal = 25 * (pairCount - 1);
    expect(capped.truncated).toBe(true);
    expect(capped.mismatches).toHaveLength(THEME_SCALE_PARITY_LIMITS.maxOutputMismatches);
    expect(capped.omittedMismatches).toBe(
      expectedTotal - THEME_SCALE_PARITY_LIMITS.maxOutputMismatches,
    );
  });
});
