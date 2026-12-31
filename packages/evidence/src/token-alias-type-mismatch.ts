/** Offline comparison of typed design-token aliases within complete theme snapshots. */
export const TOKEN_ALIAS_TYPE_MISMATCH_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;
const MAX_CHAIN_DEPTH = 1_024;
const MAX_DIAGNOSTICS = 5_000;

export interface TokenAliasTypeMismatchToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
  readonly file?: string;
  readonly line?: number;
}

export interface TokenAliasTypeMismatchTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly TokenAliasTypeMismatchToken[];
}

export interface TokenAliasTypeMismatchInventory {
  readonly themes: readonly TokenAliasTypeMismatchTheme[];
}

export interface TokenAliasTypeMismatchInput {
  readonly before: TokenAliasTypeMismatchInventory;
  readonly after: TokenAliasTypeMismatchInventory;
}

export interface TokenAliasTypeMismatchDiagnostic {
  readonly code: 'new-alias-type-mismatch';
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly theme: string;
  readonly themeFile: string;
  readonly file: string;
  readonly line?: number;
  readonly key: string;
  readonly alias: string;
  readonly path: readonly string[];
  readonly terminalKey: string;
  readonly expectedType: string;
  readonly actualType: string;
  readonly beforeTerminalKey?: string;
  readonly beforeType?: string;
}

export interface TokenAliasTypeMismatchResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly diagnostics: readonly TokenAliasTypeMismatchDiagnostic[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly type?: string;
  readonly file?: string;
  readonly line?: number;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type Resolution =
  | {
      readonly status: 'resolved';
      readonly terminalKey: string;
      readonly type: string;
    }
  | {
      readonly status: 'unknown-type';
      readonly terminalKey: string;
    }
  | {
      readonly status: 'dangling-reference' | 'alias-cycle';
      readonly reference: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildInventory(
  inventory: TokenAliasTypeMismatchInventory,
  checkLabel: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES_PER_SIDE
  ) {
    throw new Error('invalid input');
  }
  let tokenCount = 0;
  const themes = new Map<string, NormalizedTheme>();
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
      if (token.file !== undefined) checkLabel(token.file);
      if (
        token.line !== undefined &&
        (typeof token.line !== 'number' || !Number.isSafeInteger(token.line) || token.line < 1)
      ) {
        throw new Error('invalid line');
      }
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.type !== undefined ? { type: token.type } : {}),
        ...(token.file !== undefined ? { file: token.file } : {}),
        ...(token.line !== undefined ? { line: token.line } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

interface CachedResolution {
  readonly resolution: Resolution;
  readonly depth: number;
}

function resolveWithCache(
  theme: NormalizedTheme,
  startKey: string,
  cache: Map<string, CachedResolution>,
  budget: { steps: number },
): Resolution {
  const existing = cache.get(startKey);
  if (existing !== undefined) {
    if (existing.depth > MAX_CHAIN_DEPTH) throw new Error('resource limit');
    return existing.resolution;
  }

  const path: string[] = [];
  const pathIndex = new Map<string, number>();
  let current = startKey;
  let outcome: Resolution;
  let cachedDepth = 0;
  let reachedCachedSuffix = false;

  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    const cached = cache.get(current);
    if (cached !== undefined) {
      if (path.length + cached.depth > MAX_CHAIN_DEPTH) throw new Error('resource limit');
      outcome = cached.resolution;
      cachedDepth = cached.depth;
      reachedCachedSuffix = true;
      break;
    }
    if (pathIndex.has(current)) {
      outcome = { status: 'alias-cycle', reference: current };
      break;
    }
    const token = theme.tokens.get(current);
    if (!token) {
      outcome = { status: 'dangling-reference', reference: current };
      break;
    }
    pathIndex.set(current, path.length);
    path.push(current);
    if (token.alias === undefined) {
      outcome =
        token.type === undefined
          ? { status: 'unknown-type', terminalKey: current }
          : { status: 'resolved', terminalKey: current, type: token.type };
      break;
    }
    if (path.length > MAX_CHAIN_DEPTH) throw new Error('resource limit');
    current = token.alias;
  }

  for (let index = 0; index < path.length; index += 1) {
    const depth =
      outcome.status === 'resolved' || outcome.status === 'unknown-type'
        ? path.length - index - (reachedCachedSuffix ? 0 : 1) + cachedDepth
        : path.length - index + cachedDepth;
    if (depth > MAX_CHAIN_DEPTH) throw new Error('resource limit');
    cache.set(path[index]!, { resolution: outcome, depth });
  }
  return outcome;
}

function buildPath(
  theme: NormalizedTheme,
  startKey: string,
  terminalKey: string,
  budget: { steps: number },
): string[] {
  const path: string[] = [startKey];
  let current = startKey;
  while (current !== terminalKey) {
    if (path.length > MAX_CHAIN_DEPTH) throw new Error('resource limit');
    const token = theme.tokens.get(current);
    if (!token || token.alias === undefined) throw new Error('resource limit');
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    current = token.alias;
    path.push(current);
  }
  return path;
}

export function findTokenAliasTypeMismatches(
  input: TokenAliasTypeMismatchInput,
): TokenAliasTypeMismatchResult {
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

  const beforeThemes = buildInventory(input.before, checkLabel);
  const afterThemes = buildInventory(input.after, checkLabel);
  const budget = { steps: 0 };
  const diagnostics: TokenAliasTypeMismatchDiagnostic[] = [];

  for (const [themeName, afterTheme] of [...afterThemes].sort(([a], [b]) => compareStrings(a, b))) {
    const beforeTheme = beforeThemes.get(themeName);
    if (!afterTheme.complete || !beforeTheme?.complete) continue;

    const beforeCache = new Map<string, CachedResolution>();
    const afterCache = new Map<string, CachedResolution>();
    const beforeMismatched = new Set<string>();
    const beforeResolved = new Map<string, { terminalKey: string; type: string }>();

    for (const [key, token] of beforeTheme.tokens) {
      if (token.alias === undefined || token.type === undefined) continue;
      const resolved = resolveWithCache(beforeTheme, key, beforeCache, budget);
      if (resolved.status !== 'resolved') continue;
      beforeResolved.set(key, { terminalKey: resolved.terminalKey, type: resolved.type });
      if (resolved.type !== token.type) {
        beforeMismatched.add(key);
      }
    }

    for (const key of [...afterTheme.tokens.keys()].sort(compareStrings)) {
      const token = afterTheme.tokens.get(key)!;
      if (token.alias === undefined || token.type === undefined) continue;
      const resolved = resolveWithCache(afterTheme, key, afterCache, budget);
      if (resolved.status !== 'resolved') continue;
      if (resolved.type === token.type) continue;
      if (beforeMismatched.has(key)) continue;

      if (diagnostics.length >= MAX_DIAGNOSTICS) throw new Error('resource limit');

      const prior = beforeResolved.get(key);
      diagnostics.push({
        code: 'new-alias-type-mismatch',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: themeName,
        themeFile: afterTheme.file,
        file: token.file ?? afterTheme.file,
        ...(token.line !== undefined ? { line: token.line } : {}),
        key,
        alias: token.alias,
        path: buildPath(afterTheme, key, resolved.terminalKey, budget),
        terminalKey: resolved.terminalKey,
        expectedType: token.type,
        actualType: resolved.type,
        ...(prior !== undefined
          ? { beforeTerminalKey: prior.terminalKey, beforeType: prior.type }
          : {}),
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.alias, b.alias) ||
      compareStrings(a.terminalKey, b.terminalKey) ||
      compareStrings(a.expectedType, b.expectedType) ||
      compareStrings(a.actualType, b.actualType),
  );

  return {
    validatorVersion: TOKEN_ALIAS_TYPE_MISMATCH_VERSION,
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    diagnostics,
  };
}
