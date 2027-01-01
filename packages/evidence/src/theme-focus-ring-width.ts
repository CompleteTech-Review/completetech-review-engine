/** Offline detection of design token edits that reduce explicit focus outline width from positive to zero. */
export const THEME_FOCUS_RING_WIDTH_VERSION = '1.0.0';

export const THEME_FOCUS_RING_WIDTH_LIMITS = {
  maxThemesPerSide: 500,
  maxTokensPerSide: 20_000,
  maxUsages: 5_000,
  maxLabelLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxResolutionSteps: 1_000_000,
} as const;

const SUPPORTED_UNITS = new Set<SupportedFocusRingWidthUnit>(['px', 'rem', 'em']);

export type SupportedFocusRingWidthUnit = 'px' | 'rem' | 'em';

export interface FocusRingWidthToken {
  readonly key: string;
  readonly alias?: string;
  readonly value?: number;
  readonly unit?: string;
}

export interface FocusRingWidthTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly FocusRingWidthToken[];
}

export interface FocusRingWidthInventory {
  readonly themes: readonly FocusRingWidthTheme[];
}

export interface FocusRingWidthUsage {
  readonly component: string;
  readonly theme: string;
  readonly afterTheme?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface ThemeFocusRingWidthInput {
  readonly before: FocusRingWidthInventory;
  readonly after: FocusRingWidthInventory;
  readonly usages: readonly FocusRingWidthUsage[];
}

export interface ResolvedFocusRingWidth {
  readonly theme: string;
  readonly themeFile: string;
  readonly terminalKey: string;
  readonly value: number;
  readonly unit: SupportedFocusRingWidthUnit;
}

export interface FocusRingWidthReductionDiagnostic {
  readonly code: 'focus-ring-width-reduced-to-zero';
  readonly component: string;
  readonly theme: string;
  readonly afterTheme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly before: ResolvedFocusRingWidth;
  readonly after: ResolvedFocusRingWidth;
  readonly evidenceLevel: 'static_tool';
}

export type FocusRingWidthUnresolvedCode =
  | 'unknown-theme'
  | 'incomplete-theme'
  | 'missing-reference'
  | 'unknown-reference'
  | 'alias-cycle'
  | 'missing-value'
  | 'invalid-width'
  | 'missing-unit'
  | 'unsupported-unit';

export interface FocusRingWidthUnresolvedDiagnostic {
  readonly code: FocusRingWidthUnresolvedCode;
  readonly side: 'before' | 'after';
  readonly component: string;
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
  readonly unit?: string;
}

export interface ThemeFocusRingWidthResult {
  readonly comparatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly reductions: readonly FocusRingWidthReductionDiagnostic[];
  readonly unresolved: readonly FocusRingWidthUnresolvedDiagnostic[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly value?: number;
  readonly unit?: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type ResolutionResult =
  | { readonly ok: true; readonly definition: ResolvedFocusRingWidth }
  | {
      readonly ok: false;
      readonly code: FocusRingWidthUnresolvedCode;
      readonly themeFile?: string;
      readonly reference?: string;
      readonly unit?: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSupportedUnit(unit: string): unit is SupportedFocusRingWidthUnit {
  return SUPPORTED_UNITS.has(unit as SupportedFocusRingWidthUnit);
}

function buildInventory(
  inventory: FocusRingWidthInventory,
  checkLabel: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > THEME_FOCUS_RING_WIDTH_LIMITS.maxThemesPerSide
  ) {
    throw new Error('invalid input');
  }
  const themes = new Map<string, NormalizedTheme>();
  let tokenCount = 0;
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > THEME_FOCUS_RING_WIDTH_LIMITS.maxTokensPerSide) {
      throw new Error('resource limit');
    }
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.unit !== undefined) checkLabel(token.unit);
      if (token.value !== undefined) {
        if (typeof token.value !== 'number' || !Number.isFinite(token.value)) {
          throw new Error('invalid width');
        }
      }
      if (token.alias !== undefined && (token.value !== undefined || token.unit !== undefined)) {
        throw new Error('ambiguous token');
      }
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.value !== undefined ? { value: token.value === 0 ? 0 : token.value } : {}),
        ...(token.unit !== undefined ? { unit: token.unit } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveTerminalWidth(
  themes: Map<string, NormalizedTheme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): ResolutionResult {
  const theme = themes.get(themeName);
  if (!theme) {
    return { ok: false, code: 'unknown-theme' };
  }
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > THEME_FOCUS_RING_WIDTH_LIMITS.maxResolutionSteps) {
      throw new Error('resource limit');
    }
    if (visited.has(reference)) {
      return { ok: false, code: 'alias-cycle', themeFile: theme.file, reference };
    }
    const token = theme.tokens.get(reference);
    if (!token) {
      return {
        ok: false,
        code: theme.complete ? 'missing-reference' : 'unknown-reference',
        themeFile: theme.file,
        reference,
      };
    }
    visited.add(reference);
    if (token.alias === undefined) {
      if (!theme.complete) {
        return { ok: false, code: 'incomplete-theme', themeFile: theme.file, reference };
      }
      if (token.value === undefined) {
        return { ok: false, code: 'missing-value', themeFile: theme.file, reference };
      }
      if (token.value < 0) {
        return { ok: false, code: 'invalid-width', themeFile: theme.file, reference };
      }
      if (token.unit === undefined) {
        return { ok: false, code: 'missing-unit', themeFile: theme.file, reference };
      }
      if (!isSupportedUnit(token.unit)) {
        return {
          ok: false,
          code: 'unsupported-unit',
          themeFile: theme.file,
          reference,
          unit: token.unit,
        };
      }
      return {
        ok: true,
        definition: {
          theme: themeName,
          themeFile: theme.file,
          terminalKey: reference,
          value: token.value,
          unit: token.unit,
        },
      };
    }
    reference = token.alias;
  }
}

export function compareThemeFocusRingWidths(
  input: ThemeFocusRingWidthInput,
): ThemeFocusRingWidthResult {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.usages) ||
    input.usages.length > THEME_FOCUS_RING_WIDTH_LIMITS.maxUsages
  ) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > THEME_FOCUS_RING_WIDTH_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > THEME_FOCUS_RING_WIDTH_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  const beforeThemes = buildInventory(input.before, checkLabel);
  const afterThemes = buildInventory(input.after, checkLabel);
  const usages = new Map<
    string,
    {
      component: string;
      theme: string;
      afterTheme: string;
      file: string;
      line: number;
      key: string;
    }
  >();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.component);
    checkLabel(usage.theme);
    if (usage.afterTheme !== undefined) checkLabel(usage.afterTheme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1) {
      throw new Error('invalid line');
    }
    const afterTheme = usage.afterTheme ?? usage.theme;
    const coordinate = JSON.stringify([
      usage.component,
      usage.theme,
      afterTheme,
      usage.file,
      usage.line,
      usage.key,
    ]);
    usages.set(coordinate, {
      component: usage.component,
      theme: usage.theme,
      afterTheme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
    });
  }

  const reductions: FocusRingWidthReductionDiagnostic[] = [];
  const unresolved: FocusRingWidthUnresolvedDiagnostic[] = [];
  const budget = { steps: 0 };

  for (const [, usage] of [...usages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const before = resolveTerminalWidth(beforeThemes, usage.theme, usage.key, budget);
    const after = resolveTerminalWidth(afterThemes, usage.afterTheme, usage.key, budget);

    if (!before.ok) {
      unresolved.push({
        code: before.code,
        side: 'before',
        component: usage.component,
        theme: usage.theme,
        ...(before.themeFile !== undefined ? { themeFile: before.themeFile } : {}),
        file: usage.file,
        line: usage.line,
        key: usage.key,
        ...(before.reference !== undefined ? { reference: before.reference } : {}),
        ...(before.unit !== undefined ? { unit: before.unit } : {}),
      });
    }
    if (!after.ok) {
      unresolved.push({
        code: after.code,
        side: 'after',
        component: usage.component,
        theme: usage.afterTheme,
        ...(after.themeFile !== undefined ? { themeFile: after.themeFile } : {}),
        file: usage.file,
        line: usage.line,
        key: usage.key,
        ...(after.reference !== undefined ? { reference: after.reference } : {}),
        ...(after.unit !== undefined ? { unit: after.unit } : {}),
      });
    }
    if (!before.ok || !after.ok) continue;
    if (before.definition.value > 0 && after.definition.value === 0) {
      reductions.push({
        code: 'focus-ring-width-reduced-to-zero',
        component: usage.component,
        theme: usage.theme,
        afterTheme: usage.afterTheme,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        before: before.definition,
        after: after.definition,
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    comparatorVersion: THEME_FOCUS_RING_WIDTH_VERSION,
    evidenceLevel: 'static_tool',
    reductions,
    unresolved,
  };
}
