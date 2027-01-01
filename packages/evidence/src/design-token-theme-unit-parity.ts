/** Offline check that sibling themes resolve explicit token families to compatible units. */
export const DESIGN_TOKEN_THEME_UNIT_PARITY_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_FAMILIES = 5_000;
const MAX_LABEL = 1_024;
const MAX_CHARACTERS = 1_000_000;
const MAX_STEPS = 1_000_000;

export interface DesignTokenThemeUnitToken {
  readonly path: string;
  readonly alias?: string;
  readonly type?: string;
  readonly unit?: string;
  readonly file: string;
  readonly line: number;
}

export interface DesignTokenThemeUnitTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenThemeUnitToken[];
}

export interface DesignTokenThemeUnitFamily {
  readonly tokenPath: string;
  readonly requiredThemes: readonly string[];
  /** A family is compatible when all resolved units fit at least one listed group. */
  readonly allowedUnitGroups: readonly (readonly string[])[];
}

export interface DesignTokenThemeUnitParityInput {
  readonly themes: readonly DesignTokenThemeUnitTheme[];
  readonly families: readonly DesignTokenThemeUnitFamily[];
}

export interface DesignTokenThemeUnitParityDiagnostic {
  readonly code: 'incompatible-units';
  readonly theme: string;
  readonly tokenPath: string;
  readonly file: string;
  readonly line: number;
  readonly unit: string;
}

export interface DesignTokenThemeUnitParityResult {
  readonly comparatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly DesignTokenThemeUnitParityDiagnostic[];
}

interface Theme {
  readonly complete: boolean;
  readonly tokens: Map<string, DesignTokenThemeUnitToken>;
}
interface Resolved {
  readonly unit: string;
  readonly file: string;
  readonly line: number;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function compareDesignTokenThemeUnitParity(
  input: DesignTokenThemeUnitParityInput,
): DesignTokenThemeUnitParityResult {
  if (
    !object(input) ||
    !Array.isArray(input.themes) ||
    !Array.isArray(input.families) ||
    input.themes.length > MAX_THEMES ||
    input.families.length > MAX_FAMILIES
  )
    throw new Error('invalid input');
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_CHARACTERS) throw new Error('resource limit');
  }
  const inputThemes = input.themes as readonly DesignTokenThemeUnitTheme[];
  const inputFamilies = input.families as readonly DesignTokenThemeUnitFamily[];
  const themes = new Map<string, Theme>();
  let tokenCount = 0;
  for (const theme of inputThemes) {
    if (!object(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, DesignTokenThemeUnitToken>();
    for (const token of theme.tokens) {
      if (!object(token)) throw new Error('invalid token');
      label(token.path);
      label(token.file);
      if (token.alias !== undefined) label(token.alias);
      if (token.type !== undefined) label(token.type);
      if (token.unit !== undefined) label(token.unit);
      if (!Number.isSafeInteger(token.line) || (token.line as number) < 1)
        throw new Error('invalid line');
      if (tokens.has(token.path)) throw new Error('duplicate token');
      tokens.set(token.path, token as unknown as DesignTokenThemeUnitToken);
    }
    themes.set(theme.name, { complete: theme.complete, tokens });
  }
  const seenFamilies = new Set<string>();
  for (const family of inputFamilies) {
    if (
      !object(family) ||
      !Array.isArray(family.requiredThemes) ||
      !Array.isArray(family.allowedUnitGroups) ||
      !family.requiredThemes.length ||
      !family.allowedUnitGroups.length
    )
      throw new Error('invalid family');
    label(family.tokenPath);
    if (seenFamilies.has(family.tokenPath)) throw new Error('duplicate family');
    seenFamilies.add(family.tokenPath);
    const required = new Set<string>();
    for (const name of family.requiredThemes) {
      label(name);
      if (required.has(name)) throw new Error('duplicate required theme');
      required.add(name);
    }
    for (const group of family.allowedUnitGroups) {
      if (!Array.isArray(group) || !group.length) throw new Error('invalid unit group');
      const units = new Set<string>();
      for (const unit of group) {
        label(unit);
        if (units.has(unit)) throw new Error('duplicate unit');
        units.add(unit);
      }
    }
  }
  let steps = 0;
  const resolve = (name: string, path: string): Resolved | undefined => {
    const theme = themes.get(name);
    if (!theme?.complete) return undefined;
    const visited = new Set<string>();
    let current = path;
    while (true) {
      if (++steps > MAX_STEPS) throw new Error('resource limit');
      if (visited.has(current)) return undefined;
      visited.add(current);
      const token = theme.tokens.get(current);
      if (!token) return undefined;
      if (token.alias !== undefined) {
        current = token.alias;
        continue;
      }
      if (token.type !== 'dimension' || token.unit === undefined) return undefined;
      return { unit: token.unit, file: token.file, line: token.line };
    }
  };
  const diagnostics: DesignTokenThemeUnitParityDiagnostic[] = [];
  for (const family of inputFamilies) {
    const resolved = family.requiredThemes.map((theme) => ({
      theme,
      value: resolve(theme, family.tokenPath),
    }));
    if (resolved.some(({ value }) => value === undefined)) continue;
    const values = resolved as { theme: string; value: Resolved }[];
    const compatible = family.allowedUnitGroups.some((group) =>
      values.every(({ value }) => group.includes(value.unit)),
    );
    if (compatible) continue;
    for (const { theme, value } of values)
      diagnostics.push({
        code: 'incompatible-units',
        theme,
        tokenPath: family.tokenPath,
        file: value.file,
        line: value.line,
        unit: value.unit,
      });
  }
  diagnostics.sort((a, b) =>
    a.tokenPath < b.tokenPath
      ? -1
      : a.tokenPath > b.tokenPath
        ? 1
        : a.theme < b.theme
          ? -1
          : a.theme > b.theme
            ? 1
            : a.file < b.file
              ? -1
              : a.file > b.file
                ? 1
                : a.line - b.line,
  );
  return {
    comparatorVersion: DESIGN_TOKEN_THEME_UNIT_PARITY_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
