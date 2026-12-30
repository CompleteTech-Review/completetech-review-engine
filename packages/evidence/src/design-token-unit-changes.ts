/** Offline comparison of caller-normalized terminal dimension token units across two themes or revisions. */
export const DESIGN_TOKEN_UNIT_CHANGES_VERSION = '1.0.0';

const DIMENSION_TYPE = 'dimension';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenUnitToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
  readonly unit?: string;
}

export interface DesignTokenUnitTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenUnitToken[];
}

export interface DesignTokenUnitInventory {
  readonly themes: readonly DesignTokenUnitTheme[];
}

export interface DesignTokenUnitUsage {
  readonly theme: string;
  readonly afterTheme?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenUnitChangesInput {
  readonly before: DesignTokenUnitInventory;
  readonly after: DesignTokenUnitInventory;
  readonly usages: readonly DesignTokenUnitUsage[];
}

export interface DesignTokenUnitSourceDefinition {
  readonly theme: string;
  readonly themeFile: string;
  readonly terminalKey: string;
  readonly type: string;
  readonly unit: string;
}

export interface DesignTokenUnitChangeDiagnostic {
  readonly code: 'dimension-unit-changed';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly before: DesignTokenUnitSourceDefinition;
  readonly after: DesignTokenUnitSourceDefinition;
}

export type DesignTokenUnitUnprovenCode =
  | 'unknown-theme'
  | 'incomplete-theme'
  | 'missing-reference'
  | 'unknown-reference'
  | 'alias-cycle'
  | 'missing-type'
  | 'non-dimension-type'
  | 'missing-unit';

export interface DesignTokenUnitUnprovenDiagnostic {
  readonly code: DesignTokenUnitUnprovenCode;
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

export interface DesignTokenUnitChangesResult {
  readonly comparatorVersion: string;
  readonly changes: readonly DesignTokenUnitChangeDiagnostic[];
  readonly unresolved: readonly DesignTokenUnitUnprovenDiagnostic[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly type?: string;
  readonly unit?: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type ResolutionResult =
  | {
      readonly ok: true;
      readonly definition: DesignTokenUnitSourceDefinition;
    }
  | {
      readonly ok: false;
      readonly code: DesignTokenUnitUnprovenCode;
      readonly themeFile?: string;
      readonly reference?: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function buildInventory(
  inventory: DesignTokenUnitInventory,
  checkLabel: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES_PER_SIDE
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
    if (tokenCount > MAX_TOKENS_PER_SIDE) throw new Error('resource limit');
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.type !== undefined) checkLabel(token.type);
      if (token.unit !== undefined) checkLabel(token.unit);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.type !== undefined ? { type: token.type } : {}),
        ...(token.unit !== undefined ? { unit: token.unit } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveTerminalDimensionUnit(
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
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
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
      if (token.type === undefined) {
        return { ok: false, code: 'missing-type', themeFile: theme.file, reference };
      }
      if (token.type !== DIMENSION_TYPE) {
        return { ok: false, code: 'non-dimension-type', themeFile: theme.file, reference };
      }
      if (token.unit === undefined) {
        return { ok: false, code: 'missing-unit', themeFile: theme.file, reference };
      }
      return {
        ok: true,
        definition: {
          theme: themeName,
          themeFile: theme.file,
          terminalKey: reference,
          type: token.type,
          unit: token.unit,
        },
      };
    }
    reference = token.alias;
  }
}

export function compareDesignTokenUnits(
  input: DesignTokenUnitChangesInput,
): DesignTokenUnitChangesResult {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  const beforeThemes = buildInventory(input.before, checkLabel);
  const afterThemes = buildInventory(input.after, checkLabel);
  const usages = new Map<
    string,
    { theme: string; afterTheme: string; file: string; line: number; key: string }
  >();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    if (usage.afterTheme !== undefined) checkLabel(usage.afterTheme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1) {
      throw new Error('invalid line');
    }
    const afterTheme = usage.afterTheme ?? usage.theme;
    const coordinate = JSON.stringify([usage.theme, afterTheme, usage.file, usage.line, usage.key]);
    usages.set(coordinate, {
      theme: usage.theme,
      afterTheme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
    });
  }

  const changes: DesignTokenUnitChangeDiagnostic[] = [];
  const unresolved: DesignTokenUnitUnprovenDiagnostic[] = [];
  const budget = { steps: 0 };

  for (const [, usage] of [...usages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const before = resolveTerminalDimensionUnit(beforeThemes, usage.theme, usage.key, budget);
    const after = resolveTerminalDimensionUnit(afterThemes, usage.afterTheme, usage.key, budget);

    if (!before.ok) {
      unresolved.push({
        code: before.code,
        side: 'before',
        theme: usage.theme,
        ...(before.themeFile !== undefined ? { themeFile: before.themeFile } : {}),
        file: usage.file,
        line: usage.line,
        key: usage.key,
        ...(before.reference !== undefined ? { reference: before.reference } : {}),
      });
    }
    if (!after.ok) {
      unresolved.push({
        code: after.code,
        side: 'after',
        theme: usage.afterTheme,
        ...(after.themeFile !== undefined ? { themeFile: after.themeFile } : {}),
        file: usage.file,
        line: usage.line,
        key: usage.key,
        ...(after.reference !== undefined ? { reference: after.reference } : {}),
      });
    }
    if (!before.ok || !after.ok) continue;
    if (before.definition.unit !== after.definition.unit) {
      changes.push({
        code: 'dimension-unit-changed',
        theme: usage.theme,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        before: before.definition,
        after: after.definition,
      });
    }
  }

  return { comparatorVersion: DESIGN_TOKEN_UNIT_CHANGES_VERSION, changes, unresolved };
}
