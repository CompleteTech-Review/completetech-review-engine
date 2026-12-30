import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_SCALE_ORDER_LIMITS,
  DESIGN_TOKEN_SCALE_ORDER_VERSION,
  detectDesignTokenScaleReversals,
  type DesignTokenScaleOrderInput,
} from '../src/design-token-scale-order.js';

const loc = (file: string, line: number) => ({ file, line });

function multiThemeSpacingInput(): DesignTokenScaleOrderInput {
  return {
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
            { key: 'space.sm', value: 4, unit: 'px', location: loc('themes/dark.json', 2) },
            { key: 'space.md', value: 8, unit: 'px', location: loc('themes/dark.json', 3) },
            { key: 'space.lg', value: 16, unit: 'px', location: loc('themes/dark.json', 4) },
            { key: 'space.xl', value: 24, unit: 'px', location: loc('themes/dark.json', 5) },
          ],
        },
        {
          name: 'compact',
          file: 'themes/compact.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 2, unit: 'px', location: loc('themes/compact.json', 2) },
            { key: 'space.md', value: 6, unit: 'px', location: loc('themes/compact.json', 3) },
            { key: 'space.lg', value: 12, unit: 'px', location: loc('themes/compact.json', 4) },
            { key: 'space.xl', value: 18, unit: 'px', location: loc('themes/compact.json', 5) },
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
          // Clean proportional 1.5x resize: no reversal.
          name: 'light',
          file: 'themes/light-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 6, unit: 'px', location: loc('themes/light-v2.json', 2) },
            { key: 'space.md', value: 12, unit: 'px', location: loc('themes/light-v2.json', 3) },
            { key: 'space.lg', value: 24, unit: 'px', location: loc('themes/light-v2.json', 4) },
            { key: 'space.xl', value: 36, unit: 'px', location: loc('themes/light-v2.json', 5) },
          ],
        },
        {
          // Only space.md -> space.lg regresses.
          name: 'dark',
          file: 'themes/dark-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 4, unit: 'px', location: loc('themes/dark-v2.json', 2) },
            { key: 'space.md', value: 18, unit: 'px', location: loc('themes/dark-v2.json', 3) },
            { key: 'space.lg', value: 14, unit: 'px', location: loc('themes/dark-v2.json', 4) },
            { key: 'space.xl', value: 24, unit: 'px', location: loc('themes/dark-v2.json', 5) },
          ],
        },
        {
          name: 'compact',
          file: 'themes/compact-v2.json',
          complete: true,
          tokens: [
            { key: 'space.sm', value: 2, unit: 'px', location: loc('themes/compact-v2.json', 2) },
            { key: 'space.md', value: 6, unit: 'px', location: loc('themes/compact-v2.json', 3) },
            { key: 'space.lg', value: 12, unit: 'px', location: loc('themes/compact-v2.json', 4) },
            { key: 'space.xl', value: 18, unit: 'px', location: loc('themes/compact-v2.json', 5) },
          ],
        },
      ],
    },
  };
}

describe('design token scale order', () => {
  it('flags only the single regressed spacing pair in a multi-theme change and keeps proportional resize clean', () => {
    const result = detectDesignTokenScaleReversals(multiThemeSpacingInput());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_SCALE_ORDER_VERSION);
    expect(result.unassessed).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.omittedReversals).toBe(0);
    expect(result.omittedUnassessed).toBe(0);
    expect(result.reversals).toEqual([
      {
        code: 'scale-order-reversal',
        kind: 'reversed',
        scale: 'spacing',
        theme: 'dark',
        lowerKey: 'space.md',
        upperKey: 'space.lg',
        scaleLocation: {
          before: loc('scales/spacing.json', 2),
          after: loc('scales/spacing-v2.json', 2),
        },
        before: {
          lower: {
            key: 'space.md',
            terminalKey: 'space.md',
            value: 8,
            unit: 'px',
            location: loc('themes/dark.json', 3),
          },
          upper: {
            key: 'space.lg',
            terminalKey: 'space.lg',
            value: 16,
            unit: 'px',
            location: loc('themes/dark.json', 4),
          },
          delta: 8,
        },
        after: {
          lower: {
            key: 'space.md',
            terminalKey: 'space.md',
            value: 18,
            unit: 'px',
            location: loc('themes/dark-v2.json', 3),
          },
          upper: {
            key: 'space.lg',
            terminalKey: 'space.lg',
            value: 14,
            unit: 'px',
            location: loc('themes/dark-v2.json', 4),
          },
          delta: -4,
        },
      },
    ]);
  });

  it('reports strictly increasing pairs that become equal and ignores pairs that were not strictly increasing', () => {
    const result = detectDesignTokenScaleReversals({
      before: {
        scales: [
          {
            name: 'radii',
            tokens: ['r.one', 'r.two', 'r.three', 'r.four'],
            location: loc('scales.json', 10),
          },
        ],
        themes: [
          {
            name: 'default',
            file: 'default.json',
            complete: true,
            tokens: [
              { key: 'r.one', value: 4, unit: 'px', location: loc('default.json', 1) },
              { key: 'r.two', value: 8, unit: 'px', location: loc('default.json', 2) },
              { key: 'r.three', value: 8, unit: 'px', location: loc('default.json', 3) },
              { key: 'r.four', value: 6, unit: 'px', location: loc('default.json', 4) },
            ],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'radii',
            tokens: ['r.one', 'r.two', 'r.three', 'r.four'],
            location: loc('scales-v2.json', 10),
          },
        ],
        themes: [
          {
            name: 'default',
            file: 'default-v2.json',
            complete: true,
            tokens: [
              { key: 'r.one', value: 8, unit: 'px', location: loc('default-v2.json', 1) },
              { key: 'r.two', value: 8, unit: 'px', location: loc('default-v2.json', 2) },
              { key: 'r.three', value: 4, unit: 'px', location: loc('default-v2.json', 3) },
              { key: 'r.four', value: 2, unit: 'px', location: loc('default-v2.json', 4) },
            ],
          },
        ],
      },
    });
    expect(result.unassessed).toEqual([]);
    expect(result.reversals).toHaveLength(1);
    expect(result.reversals[0]?.kind).toBe('equal');
    expect(result.reversals[0]?.lowerKey).toBe('r.one');
    expect(result.reversals[0]?.upperKey).toBe('r.two');
  });

  it('uses explicit scale order rather than deriving order from token names', () => {
    const result = detectDesignTokenScaleReversals({
      before: {
        scales: [
          {
            name: 'custom-steps',
            tokens: ['zeta', 'alpha', 'mid'],
            location: loc('custom.json', 1),
          },
        ],
        themes: [
          {
            name: 'base',
            file: 'base.json',
            complete: true,
            tokens: [
              { key: 'zeta', value: 1, unit: 'rem', location: loc('base.json', 1) },
              { key: 'alpha', value: 2, unit: 'rem', location: loc('base.json', 2) },
              { key: 'mid', value: 3, unit: 'rem', location: loc('base.json', 3) },
            ],
          },
        ],
      },
      after: {
        scales: [
          {
            name: 'custom-steps',
            tokens: ['zeta', 'alpha', 'mid'],
            location: loc('custom.json', 1),
          },
        ],
        themes: [
          {
            name: 'base',
            file: 'base-v2.json',
            complete: true,
            tokens: [
              { key: 'zeta', value: 1, unit: 'rem', location: loc('base-v2.json', 1) },
              { key: 'alpha', value: 4, unit: 'rem', location: loc('base-v2.json', 2) },
              { key: 'mid', value: 3, unit: 'rem', location: loc('base-v2.json', 3) },
            ],
          },
        ],
      },
    });
    expect(result.unassessed).toEqual([]);
    expect(result.reversals).toHaveLength(1);
    expect(result.reversals[0]?.lowerKey).toBe('alpha');
    expect(result.reversals[0]?.upperKey).toBe('mid');
  });

  it('resolves valid alias chains and keeps unresolved aliases, cycles, incompatible units, missing units, changed scale definitions and incomplete themes unassessed', () => {
    const result = detectDesignTokenScaleReversals({
      before: {
        scales: [
          {
            name: 'alias-scale',
            tokens: ['a.low', 'a.high'],
            location: loc('scales.json', 1),
          },
          {
            name: 'bad-scale',
            tokens: ['u.px', 'u.rem', 'no.unit', 'dangling', 'cyc1'],
            location: loc('scales.json', 5),
          },
          {
            name: 'reordered-scale',
            tokens: ['x.1', 'x.2'],
            location: loc('scales.json', 9),
          },
          {
            name: 'removed-scale',
            tokens: ['r.1', 'r.2'],
            location: loc('scales.json', 12),
          },
        ],
        themes: [
          {
            name: 'full',
            file: 'full.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('full.json', 1) },
              { key: 'raw.low', value: 4, unit: 'px', location: loc('full.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('full.json', 3) },
              { key: 'u.px', value: 8, unit: 'px', location: loc('full.json', 4) },
              { key: 'u.rem', value: 1, unit: 'rem', location: loc('full.json', 5) },
              { key: 'no.unit', value: 16, location: loc('full.json', 6) },
              { key: 'dangling', alias: 'ghost', location: loc('full.json', 7) },
              { key: 'cyc1', alias: 'cyc2', location: loc('full.json', 8) },
              { key: 'cyc2', alias: 'cyc1', location: loc('full.json', 9) },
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
            name: 'bad-scale',
            tokens: ['u.px', 'u.rem', 'no.unit', 'dangling', 'cyc1'],
            location: loc('scales-v2.json', 5),
          },
          {
            name: 'reordered-scale',
            tokens: ['x.2', 'x.1'],
            location: loc('scales-v2.json', 9),
          },
          {
            name: 'added-scale',
            tokens: ['n.1', 'n.2'],
            location: loc('scales-v2.json', 15),
          },
        ],
        themes: [
          {
            name: 'full',
            file: 'full-v2.json',
            complete: true,
            tokens: [
              { key: 'a.low', alias: 'raw.low', location: loc('full-v2.json', 1) },
              { key: 'raw.low', value: 16, unit: 'px', location: loc('full-v2.json', 2) },
              { key: 'a.high', value: 12, unit: 'px', location: loc('full-v2.json', 3) },
              { key: 'u.px', value: 10, unit: 'px', location: loc('full-v2.json', 4) },
              { key: 'u.rem', value: 0.5, unit: 'rem', location: loc('full-v2.json', 5) },
              { key: 'no.unit', value: 16, unit: 'px', location: loc('full-v2.json', 6) },
              { key: 'dangling', alias: 'ghost', location: loc('full-v2.json', 7) },
              { key: 'cyc1', alias: 'cyc2', location: loc('full-v2.json', 8) },
              { key: 'cyc2', alias: 'cyc1', location: loc('full-v2.json', 9) },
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

    expect(result.reversals).toHaveLength(1);
    expect(result.reversals[0]?.scale).toBe('alias-scale');
    expect(result.reversals[0]?.before.lower.terminalKey).toBe('raw.low');
    expect(result.reversals[0]?.after.lower.terminalKey).toBe('raw.low');

    const codes = new Set(result.unassessed.map((u) => u.code));
    expect(codes).toEqual(
      new Set([
        'changed-scale-definition',
        'incomplete-theme',
        'incompatible-units',
        'missing-unit',
        'unresolved-alias',
      ]),
    );
  });

  it('produces deterministic results under reordered input and does not mutate input', () => {
    const original = multiThemeSpacingInput();
    const snapshot = structuredClone(original);
    const reordered: DesignTokenScaleOrderInput = {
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

    const resultA = detectDesignTokenScaleReversals(original);
    const resultB = detectDesignTokenScaleReversals(reordered);
    expect(resultB).toEqual(resultA);
    expect(original).toEqual(snapshot);
  });

  it('rejects duplicate scales, duplicate scale tokens, duplicate themes, duplicate theme tokens and non-finite values', () => {
    const base = multiThemeSpacingInput();
    expect(() =>
      detectDesignTokenScaleReversals({
        ...base,
        before: { ...base.before, scales: [...base.before.scales, base.before.scales[0]!] },
      }),
    ).toThrow('duplicate scale');

    expect(() =>
      detectDesignTokenScaleReversals({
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
      detectDesignTokenScaleReversals({
        ...base,
        after: { ...base.after, themes: [...base.after.themes, base.after.themes[0]!] },
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      detectDesignTokenScaleReversals({
        ...base,
        before: {
          ...base.before,
          themes: [
            {
              ...base.before.themes[0]!,
              tokens: [...base.before.themes[0]!.tokens, base.before.themes[0]!.tokens[0]!],
            },
          ],
        },
      }),
    ).toThrow('duplicate token');

    expect(() =>
      detectDesignTokenScaleReversals({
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

    expect(() =>
      detectDesignTokenScaleReversals({
        ...base,
        after: {
          ...base.after,
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [
                {
                  key: 'space.sm',
                  value: Number.POSITIVE_INFINITY,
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
      { length: DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxScalesPerRevision + 1 },
      (_, i) => ({
        name: `s${i}`,
        tokens: ['a', 'b'],
        location: loc('scales.json', i + 1),
      }),
    );
    expect(() =>
      detectDesignTokenScaleReversals({
        before: { scales: tooManyScales, themes: [] },
        after: { scales: [], themes: [] },
      }),
    ).toThrow('resource limit');

    // Produce > maxOutputReversals reversals (e.g. 25 scales * 45 pairs = 1125 reversals).
    const pairCount = 46;
    const tokenKeys = Array.from({ length: pairCount }, (_, i) => `k${String(i).padStart(2, '0')}`);
    const scales = Array.from({ length: 25 }, (_, s) => ({
      name: `scale-${String(s).padStart(2, '0')}`,
      tokens: tokenKeys,
      location: loc('scales.json', s + 1),
    }));
    const beforeTokens = tokenKeys.map((key, i) => ({
      key,
      value: i + 1,
      unit: 'px',
      location: loc('before.json', i + 1),
    }));
    const afterTokens = tokenKeys.map((key, i) => ({
      key,
      value: pairCount - i,
      unit: 'px',
      location: loc('after.json', i + 1),
    }));

    const capped = detectDesignTokenScaleReversals({
      before: {
        scales,
        themes: [{ name: 't', file: 'before.json', complete: true, tokens: beforeTokens }],
      },
      after: {
        scales,
        themes: [{ name: 't', file: 'after.json', complete: true, tokens: afterTokens }],
      },
    });
    const expectedTotal = 25 * (pairCount - 1);
    expect(capped.truncated).toBe(true);
    expect(capped.reversals).toHaveLength(DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputReversals);
    expect(capped.omittedReversals).toBe(
      expectedTotal - DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputReversals,
    );
  });
});
