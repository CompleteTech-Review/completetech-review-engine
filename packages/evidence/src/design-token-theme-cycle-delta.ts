/** Offline detection of alias cycles newly introduced by per-theme token overrides. */
export const DESIGN_TOKEN_THEME_CYCLE_DELTA_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface DesignTokenDefinition {
  readonly key: string;
  readonly alias?: string;
}

export interface DesignTokenBaseInventory {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenDefinition[];
}

export interface DesignTokenThemeOverride {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly overrides: readonly DesignTokenDefinition[];
}

export interface DesignTokenThemeCycleProvenance {
  readonly source: string;
  readonly evidenceLevel: string;
  readonly verified?: boolean;
}

export interface DesignTokenThemeCycleDeltaInput {
  readonly base: DesignTokenBaseInventory;
  readonly themes: readonly DesignTokenThemeOverride[];
  readonly provenance?: DesignTokenThemeCycleProvenance;
}

export interface ContributingOverrideEdge {
  readonly key: string;
  readonly alias: string;
  readonly previousAlias?: string;
}

export interface ThemeAliasCycleRecord {
  readonly code: 'inherited-alias-cycle' | 'repaired-base-alias-cycle';
  readonly theme: string;
  readonly themeFile: string;
  readonly identity: string;
  readonly memberKeys: readonly string[];
  readonly downstreamAliases: readonly string[];
}

export interface IntroducedThemeAliasCycleRecord {
  readonly code: 'theme-override-alias-cycle';
  readonly theme: string;
  readonly themeFile: string;
  readonly identity: string;
  readonly memberKeys: readonly string[];
  readonly downstreamAliases: readonly string[];
  readonly contributingOverrideEdges: readonly ContributingOverrideEdge[];
}

export interface DesignTokenThemeCycleDeltaResult {
  readonly comparatorVersion: string;
  readonly conclusive: boolean;
  readonly evidenceLevel: 'static_tool' | null;
  readonly incompleteBase: boolean;
  readonly incompleteThemes: readonly string[];
  readonly introducedCycles: readonly IntroducedThemeAliasCycleRecord[];
  readonly inheritedCycles: readonly ThemeAliasCycleRecord[];
  readonly repairedCycles: readonly ThemeAliasCycleRecord[];
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly overrides: Map<string, string | undefined>;
}

interface Cycle {
  readonly theme: string;
  readonly themeFile: string;
  readonly identity: string;
  readonly memberKeys: readonly string[];
  readonly downstreamAliases: readonly string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareCycles(
  a: { readonly theme: string; readonly memberKeys: readonly string[] },
  b: { readonly theme: string; readonly memberKeys: readonly string[] },
): number {
  return (
    compareStrings(a.theme, b.theme) ||
    compareStrings(a.memberKeys.join('\0'), b.memberKeys.join('\0'))
  );
}

function findCycles(
  themeName: string,
  themeFile: string,
  tokens: Map<string, string | undefined>,
): Cycle[] {
  const state = new Map<string, 1 | 2>();
  const cycles: Cycle[] = [];
  const reverse = new Map<string, string[]>();
  for (const [source, target] of tokens) {
    if (target !== undefined && tokens.has(target)) {
      const incoming = reverse.get(target) ?? [];
      incoming.push(source);
      reverse.set(target, incoming);
    }
  }
  for (const start of [...tokens.keys()].sort(compareStrings)) {
    if (state.has(start)) continue;
    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let key: string | undefined = start;
    while (key !== undefined && tokens.has(key) && !state.has(key) && !pathIndex.has(key)) {
      pathIndex.set(key, path.length);
      path.push(key);
      key = tokens.get(key);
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
        themeFile,
        identity: JSON.stringify([themeName, memberKeys]),
        memberKeys,
        downstreamAliases,
      });
    }
    for (const visited of path) state.set(visited, 2);
  }
  return cycles;
}

function qualifiesForStaticTool(
  provenance: DesignTokenThemeCycleProvenance | undefined,
  conclusive: boolean,
): boolean {
  if (!conclusive || provenance === undefined) return false;
  return (
    provenance.source === 'static_tool' &&
    provenance.evidenceLevel === 'static_tool' &&
    provenance.verified === true
  );
}

/**
 * Resolves effective token alias graphs from a normalized base inventory and
 * disjoint per-theme overrides, then classifies cycles as inherited, newly
 * introduced by theme overrides, or repaired relative to the base graph.
 */
export function analyzeDesignTokenThemeCycleDelta(
  input: DesignTokenThemeCycleDeltaInput,
): DesignTokenThemeCycleDeltaResult {
  if (
    !isObject(input) ||
    !isObject(input.base) ||
    typeof input.base.complete !== 'boolean' ||
    !Array.isArray(input.base.tokens) ||
    !Array.isArray(input.themes)
  ) {
    throw new Error('invalid input');
  }
  if (input.themes.length > MAX_THEMES) {
    throw new Error('resource limit');
  }
  if (input.provenance !== undefined && !isObject(input.provenance)) {
    throw new Error('invalid provenance');
  }

  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) {
      throw new Error('resource limit');
    }
  }

  checkLabel(input.base.file);
  let tokenCount = input.base.tokens.length;
  if (tokenCount > MAX_TOKENS) {
    throw new Error('resource limit');
  }

  const baseTokens = new Map<string, string | undefined>();
  for (const token of input.base.tokens) {
    if (!isObject(token)) throw new Error('invalid token');
    checkLabel(token.key);
    if (token.alias !== undefined) checkLabel(token.alias);
    if (baseTokens.has(token.key)) throw new Error('duplicate token');
    baseTokens.set(token.key, token.alias);
  }

  const themes = new Map<string, NormalizedTheme>();
  for (const theme of input.themes) {
    if (
      !isObject(theme) ||
      typeof theme.complete !== 'boolean' ||
      !Array.isArray(theme.overrides)
    ) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.overrides.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const overrides = new Map<string, string | undefined>();
    for (const override of theme.overrides) {
      if (!isObject(override)) throw new Error('invalid override');
      checkLabel(override.key);
      if (override.alias !== undefined) checkLabel(override.alias);
      if (overrides.has(override.key)) throw new Error('duplicate override');
      overrides.set(override.key, override.alias);
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, overrides });
  }

  if (!input.base.complete) {
    const incompleteThemes = [...themes.entries()]
      .filter(([, theme]) => !theme.complete)
      .map(([name]) => name)
      .sort(compareStrings);
    return {
      comparatorVersion: DESIGN_TOKEN_THEME_CYCLE_DELTA_VERSION,
      conclusive: false,
      evidenceLevel: null,
      incompleteBase: true,
      incompleteThemes,
      introducedCycles: [],
      inheritedCycles: [],
      repairedCycles: [],
    };
  }

  const incompleteThemes: string[] = [];
  const introducedCycles: IntroducedThemeAliasCycleRecord[] = [];
  const inheritedCycles: ThemeAliasCycleRecord[] = [];
  const repairedCycles: ThemeAliasCycleRecord[] = [];

  for (const themeName of [...themes.keys()].sort(compareStrings)) {
    const theme = themes.get(themeName)!;
    if (!theme.complete) {
      incompleteThemes.push(themeName);
      continue;
    }

    const baseCycles = findCycles(themeName, theme.file, baseTokens);
    const baseByIdentity = new Map<string, Cycle>();
    for (const cycle of baseCycles) {
      baseByIdentity.set(cycle.identity, cycle);
    }

    const effectiveTokens = new Map(baseTokens);
    for (const [key, alias] of theme.overrides) {
      effectiveTokens.set(key, alias);
    }

    const effectiveCycles = findCycles(themeName, theme.file, effectiveTokens);
    const effectiveIdentities = new Set<string>();

    for (const cycle of effectiveCycles) {
      effectiveIdentities.add(cycle.identity);
      if (baseByIdentity.has(cycle.identity)) {
        inheritedCycles.push({
          code: 'inherited-alias-cycle',
          theme: cycle.theme,
          themeFile: cycle.themeFile,
          identity: cycle.identity,
          memberKeys: cycle.memberKeys,
          downstreamAliases: cycle.downstreamAliases,
        });
      } else {
        const contributingOverrideEdges: ContributingOverrideEdge[] = [];
        for (const memberKey of cycle.memberKeys) {
          if (!theme.overrides.has(memberKey)) continue;
          const alias = effectiveTokens.get(memberKey);
          if (alias === undefined) continue;
          const previousAlias = baseTokens.get(memberKey);
          contributingOverrideEdges.push(
            previousAlias !== undefined
              ? { key: memberKey, alias, previousAlias }
              : { key: memberKey, alias },
          );
        }
        introducedCycles.push({
          code: 'theme-override-alias-cycle',
          theme: cycle.theme,
          themeFile: cycle.themeFile,
          identity: cycle.identity,
          memberKeys: cycle.memberKeys,
          downstreamAliases: cycle.downstreamAliases,
          contributingOverrideEdges,
        });
      }
    }

    for (const baseCycle of baseCycles) {
      if (!effectiveIdentities.has(baseCycle.identity)) {
        repairedCycles.push({
          code: 'repaired-base-alias-cycle',
          theme: baseCycle.theme,
          themeFile: baseCycle.themeFile,
          identity: baseCycle.identity,
          memberKeys: baseCycle.memberKeys,
          downstreamAliases: baseCycle.downstreamAliases,
        });
      }
    }
  }

  introducedCycles.sort(compareCycles);
  inheritedCycles.sort(compareCycles);
  repairedCycles.sort(compareCycles);

  const conclusive = incompleteThemes.length === 0;
  return {
    comparatorVersion: DESIGN_TOKEN_THEME_CYCLE_DELTA_VERSION,
    conclusive,
    evidenceLevel: qualifiesForStaticTool(input.provenance, conclusive) ? 'static_tool' : null,
    incompleteBase: false,
    incompleteThemes,
    introducedCycles,
    inheritedCycles,
    repairedCycles,
  };
}
