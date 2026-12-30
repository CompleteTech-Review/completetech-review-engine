/** Offline comparison of required explicit design token overrides across revisions. */
export const DESIGN_TOKEN_THEME_COVERAGE_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_REQUIRED_THEMES = 500;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface DesignTokenThemeCoverageDeclaration {
  readonly path: string;
  readonly file: string;
  readonly line: number;
  /** Whether the caller can use the declared value; the value itself is never supplied. */
  readonly usable?: boolean;
}

export interface DesignTokenThemeCoverageTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenThemeCoverageDeclaration[];
}

export interface DesignTokenThemeCoverageInventory {
  readonly complete: boolean;
  readonly file: string;
  readonly tokens: readonly DesignTokenThemeCoverageDeclaration[];
  readonly themes: readonly DesignTokenThemeCoverageTheme[];
}

export interface DesignTokenThemeCoverageInput {
  readonly before: DesignTokenThemeCoverageInventory;
  readonly after: DesignTokenThemeCoverageInventory;
  readonly requiredThemes: readonly string[];
}

export interface DesignTokenThemeCoverageLocation {
  readonly file: string;
  readonly line: number;
}

export type DesignTokenThemeCoverageDiagnostic =
  | {
      readonly code: 'missing-override';
      readonly theme: string;
      readonly path: string;
      readonly base: DesignTokenThemeCoverageLocation;
      readonly before: DesignTokenThemeCoverageLocation;
    }
  | {
      readonly code: 'unusable-value';
      readonly theme: string;
      readonly path: string;
      readonly base: DesignTokenThemeCoverageLocation;
      readonly after: DesignTokenThemeCoverageLocation;
    }
  | { readonly code: 'theme-removed'; readonly theme: string };

export interface DesignTokenThemeCoverageResult {
  readonly comparatorVersion: string;
  readonly conclusive: boolean;
  readonly diagnostics: readonly DesignTokenThemeCoverageDiagnostic[];
}

interface NormalizedDeclaration {
  readonly file: string;
  readonly line: number;
  readonly usable?: boolean;
}

interface NormalizedTheme {
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedDeclaration>;
}

interface NormalizedInventory {
  readonly complete: boolean;
  readonly base: Map<string, NormalizedDeclaration>;
  readonly themes: Map<string, NormalizedTheme>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildInventory(
  inventory: DesignTokenThemeCoverageInventory,
  label: (value: unknown) => asserts value is string,
): NormalizedInventory {
  if (
    !isObject(inventory) ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.themes) ||
    !Array.isArray(inventory.tokens)
  )
    throw new Error('invalid input');
  if (inventory.themes.length > MAX_THEMES) throw new Error('resource limit');
  label(inventory.file);
  let count = 0;
  const declarations = (items: readonly DesignTokenThemeCoverageDeclaration[]) => {
    count += items.length;
    if (count > MAX_TOKENS) throw new Error('resource limit');
    const result = new Map<string, NormalizedDeclaration>();
    for (const item of items) {
      if (!isObject(item)) throw new Error('invalid declaration');
      label(item.path);
      label(item.file);
      if (!Number.isSafeInteger(item.line) || (item.line as number) < 1)
        throw new Error('invalid line');
      if (item.usable !== undefined && typeof item.usable !== 'boolean')
        throw new Error('invalid declaration');
      const declaration = {
        file: item.file,
        line: item.line as number,
        ...(item.usable !== undefined ? { usable: item.usable } : {}),
      };
      const existing = result.get(item.path);
      if (existing && JSON.stringify(existing) !== JSON.stringify(declaration))
        throw new Error('conflicting declaration');
      result.set(item.path, declaration);
    }
    return result;
  };
  const base = declarations(inventory.tokens);
  const themes = new Map<string, NormalizedTheme>();
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    themes.set(theme.name, { complete: theme.complete, tokens: declarations(theme.tokens) });
  }
  return { complete: inventory.complete, base, themes };
}

/** Reports lost explicit declarations only when both caller inventories are conclusive. */
export function compareDesignTokenThemeCoverage(
  input: DesignTokenThemeCoverageInput,
): DesignTokenThemeCoverageResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.requiredThemes) ||
    input.requiredThemes.length > MAX_REQUIRED_THEMES
  )
    throw new Error('invalid input');
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  const before = buildInventory(input.before, label);
  const after = buildInventory(input.after, label);
  const required = new Set<string>();
  for (const name of input.requiredThemes) {
    label(name);
    if (required.has(name)) throw new Error('duplicate required theme');
    required.add(name);
  }
  if (!before.complete || !after.complete) {
    return {
      comparatorVersion: DESIGN_TOKEN_THEME_COVERAGE_VERSION,
      conclusive: false,
      diagnostics: [],
    };
  }

  for (const themeName of required) {
    const oldTheme = before.themes.get(themeName);
    const newTheme = after.themes.get(themeName);
    if (newTheme && (!oldTheme || !oldTheme.complete || !newTheme.complete)) {
      return {
        comparatorVersion: DESIGN_TOKEN_THEME_COVERAGE_VERSION,
        conclusive: false,
        diagnostics: [],
      };
    }
  }

  const diagnostics: DesignTokenThemeCoverageDiagnostic[] = [];
  for (const themeName of [...required].sort(compareText)) {
    const oldTheme = before.themes.get(themeName);
    const newTheme = after.themes.get(themeName);
    if (!newTheme) {
      diagnostics.push({ code: 'theme-removed', theme: themeName });
      continue;
    }
    if (!oldTheme) continue;
    for (const [path, oldOverride] of [...oldTheme.tokens].sort(([a], [b]) => compareText(a, b))) {
      const base = after.base.get(path);
      if (!base) continue;
      const newOverride = newTheme.tokens.get(path);
      if (!newOverride) {
        diagnostics.push({
          code: 'missing-override',
          theme: themeName,
          path,
          base: { file: base.file, line: base.line },
          before: { file: oldOverride.file, line: oldOverride.line },
        });
      } else if (newOverride.usable === false) {
        diagnostics.push({
          code: 'unusable-value',
          theme: themeName,
          path,
          base: { file: base.file, line: base.line },
          after: { file: newOverride.file, line: newOverride.line },
        });
      }
    }
  }
  return { comparatorVersion: DESIGN_TOKEN_THEME_COVERAGE_VERSION, conclusive: true, diagnostics };
}
