import {
  parseDesignTokenStateComparisonInput,
  resolveDesignTokenColor,
  type DesignTokenStateDistinctionInput,
  type DesignTokenStateUsage,
} from './design-token-state-distinction.js';

/** Offline comparison of explicit component state color permutations across themes. */
export const THEME_STATE_PALETTE_PERMUTATION_VERSION = '1.0.0';

export type ThemeStatePalettePermutationInput = DesignTokenStateDistinctionInput;

export interface ThemeStatePalettePermutationDiagnostic {
  readonly code: 'state-colors-swapped';
  readonly theme: string;
  readonly themeFile: string;
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
  readonly beforeColors: readonly [string, string];
  readonly afterColors: readonly [string, string];
  readonly evidenceCeiling: 'static_tool';
}

export function compareThemeStatePalettePermutation(input: ThemeStatePalettePermutationInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly ThemeStatePalettePermutationDiagnostic[];
} {
  const { before, after, pairs } = parseDesignTokenStateComparisonInput(input);
  const diagnostics: ThemeStatePalettePermutationDiagnostic[] = [];
  const budget = { steps: 0 };
  for (const [themeName, beforeTheme] of [...before].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const afterTheme = after.get(themeName);
    if (!beforeTheme.complete || !afterTheme?.complete) continue;
    for (const pair of pairs) {
      const beforeFirst = resolveDesignTokenColor(before, themeName, pair.first.key, budget);
      const beforeSecond = resolveDesignTokenColor(before, themeName, pair.second.key, budget);
      const afterFirst = resolveDesignTokenColor(after, themeName, pair.first.key, budget);
      const afterSecond = resolveDesignTokenColor(after, themeName, pair.second.key, budget);
      if (
        !beforeFirst ||
        !beforeSecond ||
        !afterFirst ||
        !afterSecond ||
        beforeFirst === beforeSecond ||
        afterFirst !== beforeSecond ||
        afterSecond !== beforeFirst
      ) {
        continue;
      }
      diagnostics.push({
        code: 'state-colors-swapped',
        theme: themeName,
        themeFile: afterTheme.file,
        component: pair.component,
        first: pair.first,
        second: pair.second,
        beforeColors: [beforeFirst, beforeSecond],
        afterColors: [afterFirst, afterSecond],
        evidenceCeiling: 'static_tool',
      });
    }
  }
  return { comparatorVersion: THEME_STATE_PALETTE_PERMUTATION_VERSION, diagnostics };
}
