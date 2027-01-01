/** Offline comparison of explicit component state color distinctions across themes. */
export const DESIGN_TOKEN_STATE_DISTINCTION_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_PAIRS = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenStateToken {
  readonly key: string;
  readonly alias?: string;
  readonly color?: string;
}

export interface DesignTokenStateTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenStateToken[];
}

export interface DesignTokenStateInventory {
  readonly themes: readonly DesignTokenStateTheme[];
}

export interface DesignTokenStateUsage {
  readonly state: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenStatePair {
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
}

export interface DesignTokenStateDistinctionInput {
  readonly before: DesignTokenStateInventory;
  readonly after: DesignTokenStateInventory;
  readonly pairs: readonly DesignTokenStatePair[];
}

export interface DesignTokenStateDistinctionDiagnostic {
  readonly code: 'state-colors-collapsed';
  readonly theme: string;
  readonly themeFile: string;
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
  readonly beforeColors: readonly [string, string];
  readonly afterColor: string;
  readonly evidenceCeiling: 'static_tool';
}

/** @internal */
export interface ResolvedDesignTokenTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, { alias?: string; color?: string }>;
}

/** @internal */
export interface ParsedDesignTokenStateComparisonInput {
  readonly before: Map<string, ResolvedDesignTokenTheme>;
  readonly after: Map<string, ResolvedDesignTokenTheme>;
  readonly pairs: readonly DesignTokenStatePair[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeColor(value: string): string | undefined {
  if (/^#[\da-fA-F]{6}$/.test(value)) return value.toUpperCase();
  if (/^#[\da-fA-F]{8}$/.test(value) && value.slice(7).toUpperCase() === 'FF') {
    return value.slice(0, 7).toUpperCase();
  }
  return undefined;
}

function buildInventory(
  inventory: DesignTokenStateInventory,
  label: (value: unknown) => asserts value is string,
): Map<string, ResolvedDesignTokenTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES
  )
    throw new Error('invalid input');
  const themes = new Map<string, ResolvedDesignTokenTheme>();
  let count = 0;
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    count += theme.tokens.length;
    if (count > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, { alias?: string; color?: string }>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      label(token.key);
      if (token.alias !== undefined) label(token.alias);
      if (token.color !== undefined) {
        if (typeof token.color !== 'string') throw new Error('invalid color');
        label(token.color);
      }
      if (token.alias !== undefined && token.color !== undefined)
        throw new Error('ambiguous token');
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.color !== undefined && normalizeColor(token.color) ? { color: token.color } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

/** @internal */
export function resolveDesignTokenColor(
  themes: Map<string, ResolvedDesignTokenTheme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): string | undefined {
  const theme = themes.get(themeName);
  if (!theme?.complete) return undefined;
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(reference)) return undefined;
    const token = theme.tokens.get(reference);
    if (!token) return undefined;
    visited.add(reference);
    if (token.alias === undefined)
      return token.color === undefined ? undefined : normalizeColor(token.color);
    reference = token.alias;
  }
}

/** @internal */
export function parseDesignTokenStateComparisonInput(
  input: DesignTokenStateDistinctionInput,
): ParsedDesignTokenStateComparisonInput {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.pairs) ||
    input.pairs.length > MAX_PAIRS
  )
    throw new Error('invalid input');
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_CHARACTERS) throw new Error('resource limit');
  }
  const before = buildInventory(input.before, label);
  const after = buildInventory(input.after, label);
  const pairs = new Map<string, DesignTokenStatePair>();
  function normalizeUsage(value: unknown): DesignTokenStateUsage {
    if (!isObject(value)) throw new Error('invalid usage');
    const state = value.state;
    const file = value.file;
    const key = value.key;
    const line = value.line;
    label(state);
    label(file);
    label(key);
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
      throw new Error('invalid line');
    return { state, file, line, key };
  }
  for (const pair of input.pairs) {
    if (!isObject(pair)) throw new Error('invalid pair');
    const component = pair.component;
    label(component);
    const normalizedFirst = normalizeUsage(pair.first);
    const normalizedSecond = normalizeUsage(pair.second);
    if (normalizedFirst.state === normalizedSecond.state) throw new Error('duplicate state');
    const [first, second] =
      normalizedFirst.state < normalizedSecond.state
        ? [normalizedFirst, normalizedSecond]
        : [normalizedSecond, normalizedFirst];
    const normalized: DesignTokenStatePair = {
      component,
      first,
      second,
    };
    const id = JSON.stringify([normalized.component, normalized.first, normalized.second]);
    if (pairs.has(id)) continue;
    pairs.set(id, normalized);
  }
  const orderedPairs = [...pairs.values()].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'),
  );
  return { before, after, pairs: orderedPairs };
}

export function compareDesignTokenStateDistinction(input: DesignTokenStateDistinctionInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly DesignTokenStateDistinctionDiagnostic[];
} {
  const { before, after, pairs: orderedPairs } = parseDesignTokenStateComparisonInput(input);
  const diagnostics: DesignTokenStateDistinctionDiagnostic[] = [];
  const budget = { steps: 0 };
  for (const [themeName, beforeTheme] of [...before].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const afterTheme = after.get(themeName);
    if (!beforeTheme.complete || !afterTheme?.complete) continue;
    for (const pair of orderedPairs) {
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
        afterFirst !== afterSecond
      )
        continue;
      diagnostics.push({
        code: 'state-colors-collapsed',
        theme: themeName,
        themeFile: afterTheme.file,
        component: pair.component,
        first: pair.first,
        second: pair.second,
        beforeColors: [beforeFirst, beforeSecond],
        afterColor: afterFirst,
        evidenceCeiling: 'static_tool',
      });
    }
  }
  return { comparatorVersion: DESIGN_TOKEN_STATE_DISTINCTION_VERSION, diagnostics };
}
