/** Offline comparison of caller-normalized terminal design token types against usage expectations. */
export const DESIGN_TOKEN_TYPE_DELTA_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenTypeToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
}

export interface DesignTokenTypeTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenTypeToken[];
}

export interface DesignTokenTypeInventory {
  readonly themes: readonly DesignTokenTypeTheme[];
}

export interface DesignTokenTypeUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly expectedType: string;
}

export interface DesignTokenTypeDeltaInput {
  readonly before: DesignTokenTypeInventory;
  readonly after: DesignTokenTypeInventory;
  readonly usages: readonly DesignTokenTypeUsage[];
}

export interface DesignTokenTypeDeltaDiagnostic {
  readonly code: 'type-mismatch-introduced';
  readonly theme: string;
  readonly themeFile: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly beforeTerminalKey: string;
  readonly afterTerminalKey: string;
  readonly expectedType: string;
  readonly beforeType: string;
  readonly afterType: string;
}

interface NormalizedToken {
  readonly alias?: string;
  readonly type?: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

interface ResolvedType {
  readonly themeFile: string;
  readonly terminalKey: string;
  readonly type?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function buildInventory(
  inventory: DesignTokenTypeInventory,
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
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.type !== undefined ? { type: token.type } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveTerminalType(
  themes: Map<string, NormalizedTheme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): ResolvedType | undefined {
  const theme = themes.get(themeName);
  if (!theme || !theme.complete) return undefined;
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(reference)) return undefined;
    const token = theme.tokens.get(reference);
    if (!token) return undefined;
    visited.add(reference);
    if (token.alias === undefined) {
      return {
        themeFile: theme.file,
        terminalKey: reference,
        ...(token.type !== undefined ? { type: token.type } : {}),
      };
    }
    reference = token.alias;
  }
}

export function compareDesignTokenTypes(input: DesignTokenTypeDeltaInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly DesignTokenTypeDeltaDiagnostic[];
} {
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
  const usages = new Map<string, DesignTokenTypeUsage>();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    checkLabel(usage.expectedType);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1) {
      throw new Error('invalid line');
    }
    const normalizedUsage: DesignTokenTypeUsage = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      expectedType: usage.expectedType,
    };
    const coordinate = JSON.stringify([
      normalizedUsage.theme,
      normalizedUsage.file,
      normalizedUsage.line,
      normalizedUsage.key,
    ]);
    const existing = usages.get(coordinate);
    if (existing && existing.expectedType !== normalizedUsage.expectedType) {
      throw new Error('conflicting usage');
    }
    usages.set(coordinate, normalizedUsage);
  }
  const diagnostics: DesignTokenTypeDeltaDiagnostic[] = [];
  const budget = { steps: 0 };
  for (const [, usage] of [...usages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const before = resolveTerminalType(beforeThemes, usage.theme, usage.key, budget);
    const after = resolveTerminalType(afterThemes, usage.theme, usage.key, budget);
    if (!before || !after) continue;
    if (before.type === undefined || after.type === undefined) continue;
    const beforeMatches = before.type === usage.expectedType;
    const afterMatches = after.type === usage.expectedType;
    if (beforeMatches && !afterMatches) {
      diagnostics.push({
        code: 'type-mismatch-introduced',
        theme: usage.theme,
        themeFile: after.themeFile,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        beforeTerminalKey: before.terminalKey,
        afterTerminalKey: after.terminalKey,
        expectedType: usage.expectedType,
        beforeType: before.type,
        afterType: after.type,
      });
    }
  }
  return { comparatorVersion: DESIGN_TOKEN_TYPE_DELTA_VERSION, diagnostics };
}
