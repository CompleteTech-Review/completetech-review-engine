import { describe, expect, it } from 'vitest';
import {
  THEME_SPACING_RATIO_DRIFT_LIMITS,
  THEME_SPACING_RATIO_DRIFT_VERSION,
  compareThemeSpacingRatios,
  type ThemeSpacingRatioDriftInput,
  type ThemeSpacingToken,
  type ThemeSpacingTokenPair,
} from '../src/theme-spacing-ratio-drift.js';

const spacingPair: ThemeSpacingTokenPair = {
  component: 'Card',
  numerator: { file: 'src/card.css', line: 12, key: 'space.card.padding' },
  denominator: { file: 'src/card.css', line: 18, key: 'space.card.gap' },
};

function baseInput() {
  return {
    before: {
      themes: [
        {
          name: 'light',
          file: 'tokens/light.json',
          complete: true,
          tokens: [
            { key: 'space.card.padding', alias: 'space.lg' },
            { key: 'space.lg', value: '16', unit: 'px' },
            { key: 'space.card.gap', alias: 'space.sm' },
            { key: 'space.sm', value: '8', unit: 'px' },
          ] as ThemeSpacingToken[],
        },
        {
          name: 'dark',
          file: 'tokens/dark.json',
          complete: true,
          tokens: [
            { key: 'space.card.padding', alias: 'space.lg' },
            { key: 'space.lg', value: '16', unit: 'px' },
            { key: 'space.card.gap', alias: 'space.sm' },
            { key: 'space.sm', value: '8', unit: 'px' },
          ] as ThemeSpacingToken[],
        },
      ],
    },
    after: {
      themes: [
        {
          name: 'light',
          file: 'tokens/light.json',
          complete: true,
          tokens: [
            { key: 'space.card.padding', alias: 'space.lg' },
            { key: 'space.lg', value: '16', unit: 'px' },
            { key: 'space.card.gap', alias: 'space.sm' },
            { key: 'space.sm', value: '8', unit: 'px' },
          ] as ThemeSpacingToken[],
        },
        {
          name: 'dark',
          file: 'tokens/dark.json',
          complete: true,
          tokens: [
            { key: 'space.card.padding', alias: 'space.lg' },
            { key: 'space.lg', value: '24', unit: 'px' },
            { key: 'space.card.gap', alias: 'space.sm' },
            { key: 'space.sm', value: '8', unit: 'px' },
          ] as ThemeSpacingToken[],
        },
      ],
    },
    pairs: [spacingPair] as ThemeSpacingTokenPair[],
  };
}

describe('theme spacing ratio drift', () => {
  it('detects when previously equivalent ratios diverge after one theme changes one token', () => {
    const result = compareThemeSpacingRatios(baseInput());

    expect(result.comparatorVersion).toBe(THEME_SPACING_RATIO_DRIFT_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.uncertainty).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([
      {
        code: 'theme-spacing-ratio-drift',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        themes: ['dark', 'light'],
        beforeRatio: { numerator: '2', denominator: '1', canonical: '2/1' },
        afterRatios: [
          { numerator: '3', denominator: '1', canonical: '3/1' },
          { numerator: '2', denominator: '1', canonical: '2/1' },
        ],
        orderPreserved: true,
        snapshots: {
          first: {
            theme: 'dark',
            before: {
              themeFile: 'tokens/dark.json',
              numerator: { terminalKey: 'space.lg', value: '16', unit: 'px' },
              denominator: { terminalKey: 'space.sm', value: '8', unit: 'px' },
              ratio: { numerator: '2', denominator: '1', canonical: '2/1' },
            },
            after: {
              themeFile: 'tokens/dark.json',
              numerator: { terminalKey: 'space.lg', value: '24', unit: 'px' },
              denominator: { terminalKey: 'space.sm', value: '8', unit: 'px' },
              ratio: { numerator: '3', denominator: '1', canonical: '3/1' },
            },
          },
          second: {
            theme: 'light',
            before: {
              themeFile: 'tokens/light.json',
              numerator: { terminalKey: 'space.lg', value: '16', unit: 'px' },
              denominator: { terminalKey: 'space.sm', value: '8', unit: 'px' },
              ratio: { numerator: '2', denominator: '1', canonical: '2/1' },
            },
            after: {
              themeFile: 'tokens/light.json',
              numerator: { terminalKey: 'space.lg', value: '16', unit: 'px' },
              denominator: { terminalKey: 'space.sm', value: '8', unit: 'px' },
              ratio: { numerator: '2', denominator: '1', canonical: '2/1' },
            },
          },
        },
        evidenceCeiling: 'static_tool',
      },
    ]);
  });

  it('reports no drift on a proportional rescale', () => {
    const input: ThemeSpacingRatioDriftInput = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'tokens/light.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '16', unit: 'px' },
              { key: 'space.card.gap', value: '8', unit: 'px' },
            ],
          },
          {
            name: 'dark',
            file: 'tokens/dark.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '12', unit: 'px' },
              { key: 'space.card.gap', value: '6', unit: 'px' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'tokens/light.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '24', unit: 'px' },
              { key: 'space.card.gap', value: '12', unit: 'px' },
            ],
          },
          {
            name: 'dark',
            file: 'tokens/dark.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '30', unit: 'px' },
              { key: 'space.card.gap', value: '15', unit: 'px' },
            ],
          },
        ],
      },
      pairs: [spacingPair],
    };

    const result = compareThemeSpacingRatios(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainty).toEqual([]);
  });

  it('treats equivalent decimal spellings as equal using exact decimal arithmetic', () => {
    const input: ThemeSpacingRatioDriftInput = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'tokens/light.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '0.300', unit: 'rem' },
              { key: 'space.card.gap', value: '0.1', unit: 'rem' },
            ],
          },
          {
            name: 'dark',
            file: 'tokens/dark.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '00.60', unit: 'px' },
              { key: 'space.card.gap', value: '.2000', unit: 'px' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'tokens/light.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '0.9', unit: 'rem' },
              { key: 'space.card.gap', value: '0.30', unit: 'rem' },
            ],
          },
          {
            name: 'dark',
            file: 'tokens/dark.json',
            complete: true,
            tokens: [
              { key: 'space.card.padding', value: '3.000', unit: 'px' },
              { key: 'space.card.gap', value: '1', unit: 'px' },
            ],
          },
        ],
      },
      pairs: [spacingPair],
    };

    const result = compareThemeSpacingRatios(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainty).toEqual([]);
  });

  it('preserves mixed units within a ratio as uncertainty without converting units', () => {
    const input = baseInput();
    input.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '1.5', unit: 'rem' },
      { key: 'space.card.gap', value: '8', unit: 'px' },
    ];

    const result = compareThemeSpacingRatios(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainty).toEqual([
      {
        code: 'incompatible-units',
        side: 'after',
        theme: 'dark',
        themeFile: 'tokens/dark.json',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        numeratorUnit: 'rem',
        denominatorUnit: 'px',
        evidenceCeiling: 'static_tool',
      },
    ]);
  });

  it('preserves a missing denominator and alias cycles as uncertainty', () => {
    const input = baseInput();
    input.after.themes[1]!.tokens = [{ key: 'space.card.padding', value: '24', unit: 'px' }];

    const missingResult = compareThemeSpacingRatios(input);
    expect(missingResult.diagnostics).toEqual([]);
    expect(missingResult.uncertainty).toEqual([
      {
        code: 'unresolved-reference',
        side: 'after',
        theme: 'dark',
        themeFile: 'tokens/dark.json',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        role: 'denominator',
        reference: 'space.card.gap',
        evidenceCeiling: 'static_tool',
      },
    ]);

    const cycleInput = baseInput();
    cycleInput.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '24', unit: 'px' },
      { key: 'space.card.gap', alias: 'loop' },
      { key: 'loop', alias: 'space.card.gap' },
    ];
    const cycleResult = compareThemeSpacingRatios(cycleInput);
    expect(cycleResult.diagnostics).toEqual([]);
    expect(cycleResult.uncertainty).toEqual([
      {
        code: 'unresolved-reference',
        side: 'after',
        theme: 'dark',
        themeFile: 'tokens/dark.json',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        role: 'denominator',
        reference: 'space.card.gap',
        evidenceCeiling: 'static_tool',
      },
    ]);
  });

  it('preserves unavailable and incomplete themes as uncertainty', () => {
    const unavailable = baseInput();
    unavailable.after.themes = [unavailable.after.themes[0]!];
    const unavailableResult = compareThemeSpacingRatios(unavailable);
    expect(unavailableResult.diagnostics).toEqual([]);
    expect(unavailableResult.uncertainty).toEqual([
      {
        code: 'unavailable-theme',
        side: 'after',
        theme: 'dark',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        evidenceCeiling: 'static_tool',
      },
    ]);

    const incomplete = baseInput();
    incomplete.after.themes[1]!.complete = false;
    const incompleteResult = compareThemeSpacingRatios(incomplete);
    expect(incompleteResult.diagnostics).toEqual([]);
    expect(incompleteResult.uncertainty).toEqual([
      {
        code: 'incomplete-theme',
        side: 'after',
        theme: 'dark',
        themeFile: 'tokens/dark.json',
        component: 'Card',
        numerator: spacingPair.numerator,
        denominator: spacingPair.denominator,
        evidenceCeiling: 'static_tool',
      },
    ]);
  });

  it('is deterministic when inventory and pair order are reversed', () => {
    const input = baseInput();
    const expected = compareThemeSpacingRatios(input);

    const reversed: ThemeSpacingRatioDriftInput = {
      before: {
        themes: [...input.before.themes]
          .reverse()
          .map((theme) => ({ ...theme, tokens: [...theme.tokens].reverse() })),
      },
      after: {
        themes: [...input.after.themes]
          .reverse()
          .map((theme) => ({ ...theme, tokens: [...theme.tokens].reverse() })),
      },
      pairs: [...input.pairs, spacingPair].reverse(),
    };

    expect(compareThemeSpacingRatios(reversed)).toEqual(expected);
  });

  it('reports non-positive, invalid, and missing-unit values as uncertainty', () => {
    const nonPositive = baseInput();
    nonPositive.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '16', unit: 'px' },
      { key: 'space.card.gap', value: '0.00', unit: 'px' },
    ];
    expect(compareThemeSpacingRatios(nonPositive).uncertainty.map((u) => u.code)).toEqual([
      'non-positive-value',
    ]);

    const negative = baseInput();
    negative.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '-16', unit: 'px' },
      { key: 'space.card.gap', value: '8', unit: 'px' },
    ];
    expect(compareThemeSpacingRatios(negative).uncertainty.map((u) => u.code)).toEqual([
      'non-positive-value',
    ]);

    const invalid = baseInput();
    invalid.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: 'calc(1rem + 2px)', unit: 'px' },
      { key: 'space.card.gap', value: '8', unit: 'px' },
    ];
    expect(compareThemeSpacingRatios(invalid).uncertainty.map((u) => u.code)).toEqual([
      'invalid-value',
    ]);

    const missingUnit = baseInput();
    missingUnit.after.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '16' },
      { key: 'space.card.gap', value: '8', unit: 'px' },
    ];
    expect(compareThemeSpacingRatios(missingUnit).uncertainty.map((u) => u.code)).toEqual([
      'missing-unit',
    ]);
  });

  it('ignores pairs whose ratios were not equivalent before', () => {
    const input = baseInput();
    input.before.themes[1]!.tokens = [
      { key: 'space.card.padding', value: '20', unit: 'px' },
      { key: 'space.card.gap', value: '8', unit: 'px' },
    ];

    const result = compareThemeSpacingRatios(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainty).toEqual([]);
  });

  it('rejects malformed, duplicate, ambiguous, and oversized inputs', () => {
    const duplicateTheme = baseInput();
    duplicateTheme.before.themes.push({ ...duplicateTheme.before.themes[0]! });
    expect(() => compareThemeSpacingRatios(duplicateTheme)).toThrow('duplicate theme');

    const ambiguousToken = baseInput();
    ambiguousToken.before.themes[0]!.tokens[0] = {
      key: 'space.card.padding',
      alias: 'space.lg',
      value: '16',
      unit: 'px',
    };
    expect(() => compareThemeSpacingRatios(ambiguousToken)).toThrow('ambiguous token');

    const invalidLine = baseInput();
    invalidLine.pairs = [
      {
        ...spacingPair,
        numerator: { ...spacingPair.numerator, line: 0 },
      },
    ];
    expect(() => compareThemeSpacingRatios(invalidLine)).toThrow('invalid line');

    const tooManyDigits = baseInput();
    tooManyDigits.after.themes[1]!.tokens[1] = {
      key: 'space.lg',
      value: '1'.repeat(THEME_SPACING_RATIO_DRIFT_LIMITS.maxDecimalDigits + 1),
      unit: 'px',
    };
    expect(() => compareThemeSpacingRatios(tooManyDigits)).toThrow('resource limit');

    const tooLongDecimal = baseInput();
    tooLongDecimal.after.themes[1]!.tokens[1] = {
      key: 'space.lg',
      value: '0'.repeat(THEME_SPACING_RATIO_DRIFT_LIMITS.maxDecimalLength + 1),
      unit: 'px',
    };
    expect(() => compareThemeSpacingRatios(tooLongDecimal)).toThrow('resource limit');
  });
});
