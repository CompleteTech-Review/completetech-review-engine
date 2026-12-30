/** Offline comparison of caller-normalized theme token alias graphs. */
export const TOKEN_ALIAS_CYCLES_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface TokenAliasCycleToken {
  readonly key: string;
  readonly alias?: string;
}

export interface TokenAliasCycleTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly TokenAliasCycleToken[];
}

export interface TokenAliasCycleInventory {
  readonly themes: readonly TokenAliasCycleTheme[];
}

export interface TokenAliasCycleInput {
  readonly before: TokenAliasCycleInventory;
  readonly after: TokenAliasCycleInventory;
}

export interface TokenAliasCycleDiagnostic {
  readonly code: 'new-alias-cycle';
  readonly theme: string;
  readonly themeFile: string;
  readonly memberKeys: readonly string[];
  readonly downstreamAliases: readonly string[];
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, string | undefined>;
}

interface Cycle {
  readonly theme: string;
  readonly themeFile: string;
  readonly memberKeys: readonly string[];
  readonly downstreamAliases: readonly string[];
  readonly identity: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function buildInventory(
  inventory: TokenAliasCycleInventory,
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
    const tokens = new Map<string, string | undefined>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, token.alias);
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function findCycles(themeName: string, theme: NormalizedTheme): Cycle[] {
  const state = new Map<string, 1 | 2>();
  const cycles: Cycle[] = [];
  const reverse = new Map<string, string[]>();
  for (const [source, target] of theme.tokens) {
    if (target !== undefined && theme.tokens.has(target)) {
      const incoming = reverse.get(target) ?? [];
      incoming.push(source);
      reverse.set(target, incoming);
    }
  }
  for (const start of [...theme.tokens.keys()].sort(compareStrings)) {
    if (state.has(start)) continue;
    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let key: string | undefined = start;
    while (key !== undefined && theme.tokens.has(key) && !state.has(key) && !pathIndex.has(key)) {
      pathIndex.set(key, path.length);
      path.push(key);
      key = theme.tokens.get(key);
    }
    if (key !== undefined && pathIndex.has(key)) {
      const memberKeys = path.slice(pathIndex.get(key)!).sort(compareStrings);
      const members = new Set(memberKeys);
      const reachable = new Set(members);
      const queue = [...members];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        for (const source of reverse.get(queue[cursor]!) ?? []) {
          if (!reachable.has(source)) {
            reachable.add(source);
            queue.push(source);
          }
        }
      }
      const downstreamAliases = [...reachable]
        .filter((candidate) => !members.has(candidate))
        .sort(compareStrings);
      cycles.push({
        theme: themeName,
        themeFile: theme.file,
        memberKeys,
        downstreamAliases,
        identity: JSON.stringify([themeName, memberKeys]),
      });
    }
    for (const visited of path) state.set(visited, 2);
  }
  return cycles;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareTokenAliasCycles(input: TokenAliasCycleInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly TokenAliasCycleDiagnostic[];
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
  const beforeThemes = buildInventory(input.before, checkLabel);
  const afterThemes = buildInventory(input.after, checkLabel);
  const beforeIdentities = new Set<string>();
  for (const [name, theme] of beforeThemes) {
    if (theme.complete) {
      for (const cycle of findCycles(name, theme)) beforeIdentities.add(cycle.identity);
    }
  }
  const diagnostics: TokenAliasCycleDiagnostic[] = [];
  for (const [name, theme] of afterThemes) {
    const beforeTheme = beforeThemes.get(name);
    if (!theme.complete || !beforeTheme?.complete) continue;
    for (const cycle of findCycles(name, theme)) {
      if (!beforeIdentities.has(cycle.identity)) {
        diagnostics.push({
          code: 'new-alias-cycle',
          theme: cycle.theme,
          themeFile: cycle.themeFile,
          memberKeys: cycle.memberKeys,
          downstreamAliases: cycle.downstreamAliases,
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.memberKeys.join('\0'), b.memberKeys.join('\0')),
  );
  return { comparatorVersion: TOKEN_ALIAS_CYCLES_VERSION, diagnostics };
}
