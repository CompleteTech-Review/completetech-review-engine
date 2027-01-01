/** Offline comparison of normalized theme token key inventories. */
export const THEME_TOKEN_AVAILABILITY_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface ThemeTokenAvailabilityToken {
  readonly key: string;
  readonly alias?: string;
  readonly value?: unknown;
}

export interface ThemeTokenAvailabilityTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeTokenAvailabilityToken[];
}

export interface ThemeTokenAvailabilityInventory {
  readonly themes: readonly ThemeTokenAvailabilityTheme[];
}

export interface ThemeTokenAvailabilityInput {
  readonly before: ThemeTokenAvailabilityInventory;
  readonly after: ThemeTokenAvailabilityInventory;
}

export interface ThemeTokenAvailabilityDiagnostic {
  readonly code: 'token-lost' | 'unknown-availability';
  readonly theme: string;
  readonly beforeThemeFile: string;
  readonly afterThemeFile: string;
  readonly key: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly keys: Set<string>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function compareThemeTokenAvailability(input: ThemeTokenAvailabilityInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly ThemeTokenAvailabilityDiagnostic[];
} {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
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
  function buildInventory(
    inventory: ThemeTokenAvailabilityInventory,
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
      const keys = new Set<string>();
      for (const token of theme.tokens) {
        if (!isObject(token)) throw new Error('invalid token');
        checkLabel(token.key);
        if (token.alias !== undefined) checkLabel(token.alias);
        if (keys.has(token.key)) throw new Error('duplicate token');
        keys.add(token.key);
      }
      themes.set(theme.name, { file: theme.file, complete: theme.complete, keys });
    }
    return themes;
  }

  const beforeThemes = buildInventory(input.before);
  const afterThemes = buildInventory(input.after);
  const diagnostics: ThemeTokenAvailabilityDiagnostic[] = [];
  for (const [themeName, before] of [...beforeThemes].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const after = afterThemes.get(themeName);
    // A removed theme is not evidence that each token in it was individually lost.
    if (!after) continue;
    for (const key of [...before.keys].sort()) {
      if (after.keys.has(key)) continue;
      diagnostics.push({
        code: after.complete ? 'token-lost' : 'unknown-availability',
        theme: themeName,
        beforeThemeFile: before.file,
        afterThemeFile: after.file,
        key,
      });
    }
  }
  return { comparatorVersion: THEME_TOKEN_AVAILABILITY_VERSION, diagnostics };
}
