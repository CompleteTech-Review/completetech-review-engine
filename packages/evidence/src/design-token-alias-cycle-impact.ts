/** Offline comparison of design token usages whose alias chain becomes blocked by a cycle. */
export const DESIGN_TOKEN_ALIAS_CYCLE_IMPACT_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;
const MAX_OUTPUT_DIAGNOSTICS = 5_000;
const MAX_OUTPUT_USAGES = 5_000;
const MAX_OUTPUT_KEYS = 20_000;

export interface DesignTokenAliasCycleImpactToken {
  readonly key: string;
  readonly alias?: string;
}

export interface DesignTokenAliasCycleImpactTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenAliasCycleImpactToken[];
}

export interface DesignTokenAliasCycleImpactInventory {
  readonly themes: readonly DesignTokenAliasCycleImpactTheme[];
}

export interface DesignTokenAliasCycleImpactUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenAliasCycleImpactInput {
  readonly before: DesignTokenAliasCycleImpactInventory;
  readonly after: DesignTokenAliasCycleImpactInventory;
  readonly usages: readonly DesignTokenAliasCycleImpactUsage[];
}

export interface DesignTokenAliasCycleImpactLocation {
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenAliasCycleImpactDiagnostic {
  readonly code: 'newly-cyclic-usage';
  readonly theme: string;
  readonly themeFile: string;
  readonly cycleMemberKeys: readonly string[];
  readonly upstreamAliases: readonly string[];
  readonly usages: readonly DesignTokenAliasCycleImpactLocation[];
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, string | undefined>;
}

type BeforeOutcome = 'resolves' | 'unresolved';

type AfterOutcome =
  { readonly kind: 'non-cyclic' } | { readonly kind: 'cycle'; readonly cycleId: string };

interface CycleBucket {
  readonly theme: string;
  readonly themeFile: string;
  readonly cycleMemberKeys: readonly string[];
  readonly upstreamAliases: Set<string>;
  readonly usages: DesignTokenAliasCycleImpactLocation[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildInventory(
  inventory: DesignTokenAliasCycleImpactInventory,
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
    const tokens = new Map<string, string | undefined>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, token.alias as string | undefined);
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolvesInBefore(
  theme: NormalizedTheme,
  key: string,
  memo: Map<string, BeforeOutcome>,
  budget: { steps: number },
): boolean {
  const path: string[] = [];
  const pathSet = new Set<string>();
  let reference: string | undefined = key;

  while (reference !== undefined) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    const cached = memo.get(reference);
    if (cached !== undefined) {
      for (const visited of path) memo.set(visited, cached);
      return cached === 'resolves';
    }
    if (pathSet.has(reference) || !theme.tokens.has(reference)) {
      for (const visited of path) memo.set(visited, 'unresolved');
      return false;
    }
    pathSet.add(reference);
    path.push(reference);
    reference = theme.tokens.get(reference);
  }

  for (const visited of path) memo.set(visited, 'resolves');
  return true;
}

function traceAfterCycle(
  themeName: string,
  theme: NormalizedTheme,
  key: string,
  memo: Map<string, AfterOutcome>,
  buckets: Map<string, CycleBucket>,
  budget: { steps: number },
): CycleBucket | undefined {
  const path: string[] = [];
  const pathIndex = new Map<string, number>();
  let reference: string | undefined = key;

  while (reference !== undefined) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    const cached = memo.get(reference);
    if (cached !== undefined) {
      if (cached.kind === 'non-cyclic') {
        for (const visited of path) memo.set(visited, cached);
        return undefined;
      }
      const bucket = buckets.get(cached.cycleId)!;
      for (const visited of path) {
        memo.set(visited, cached);
        bucket.upstreamAliases.add(visited);
      }
      return bucket;
    }
    const existingIndex = pathIndex.get(reference);
    if (existingIndex !== undefined) {
      const cycleMemberKeys = path.slice(existingIndex).sort(compareStrings);
      const cycleId = JSON.stringify([themeName, cycleMemberKeys]);
      let bucket = buckets.get(cycleId);
      if (!bucket) {
        if (buckets.size >= MAX_OUTPUT_DIAGNOSTICS) throw new Error('resource limit');
        bucket = {
          theme: themeName,
          themeFile: theme.file,
          cycleMemberKeys,
          upstreamAliases: new Set<string>(),
          usages: [],
        };
        buckets.set(cycleId, bucket);
      }
      const outcome: AfterOutcome = { kind: 'cycle', cycleId };
      for (let i = existingIndex; i < path.length; i++) {
        memo.set(path[i]!, outcome);
      }
      for (let i = 0; i < existingIndex; i++) {
        const upstream = path[i]!;
        memo.set(upstream, outcome);
        bucket.upstreamAliases.add(upstream);
      }
      return bucket;
    }
    if (!theme.tokens.has(reference)) {
      const outcome: AfterOutcome = { kind: 'non-cyclic' };
      for (const visited of path) memo.set(visited, outcome);
      return undefined;
    }
    pathIndex.set(reference, path.length);
    path.push(reference);
    reference = theme.tokens.get(reference);
  }

  const outcome: AfterOutcome = { kind: 'non-cyclic' };
  for (const visited of path) memo.set(visited, outcome);
  return undefined;
}

export function compareDesignTokenAliasCycleImpact(input: DesignTokenAliasCycleImpactInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly DesignTokenAliasCycleImpactDiagnostic[];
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

  const usages = new Map<string, DesignTokenAliasCycleImpactUsage>();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1) {
      throw new Error('invalid line');
    }
    usages.set(JSON.stringify([usage.theme, usage.file, usage.line, usage.key]), {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
    });
  }

  const beforeMemos = new Map<string, Map<string, BeforeOutcome>>();
  const afterMemos = new Map<string, Map<string, AfterOutcome>>();
  const buckets = new Map<string, CycleBucket>();
  const budget = { steps: 0 };
  let totalUsages = 0;

  for (const [, usage] of [...usages].sort(([left], [right]) => compareStrings(left, right))) {
    const beforeTheme = beforeThemes.get(usage.theme);
    const afterTheme = afterThemes.get(usage.theme);
    if (!beforeTheme?.complete || !afterTheme?.complete) continue;

    let beforeMemo = beforeMemos.get(usage.theme);
    if (!beforeMemo) {
      beforeMemo = new Map<string, BeforeOutcome>();
      beforeMemos.set(usage.theme, beforeMemo);
    }
    if (!resolvesInBefore(beforeTheme, usage.key, beforeMemo, budget)) continue;

    let afterMemo = afterMemos.get(usage.theme);
    if (!afterMemo) {
      afterMemo = new Map<string, AfterOutcome>();
      afterMemos.set(usage.theme, afterMemo);
    }
    const bucket = traceAfterCycle(usage.theme, afterTheme, usage.key, afterMemo, buckets, budget);
    if (!bucket) continue;

    if (++totalUsages > MAX_OUTPUT_USAGES) throw new Error('resource limit');
    bucket.usages.push({ file: usage.file, line: usage.line, key: usage.key });
  }

  let outputKeys = 0;
  const diagnostics: DesignTokenAliasCycleImpactDiagnostic[] = [];
  for (const bucket of buckets.values()) {
    outputKeys += bucket.cycleMemberKeys.length + bucket.upstreamAliases.size;
    if (outputKeys > MAX_OUTPUT_KEYS) throw new Error('resource limit');
    const sortedUsages = [...bucket.usages].sort(
      (a, b) => compareStrings(a.file, b.file) || a.line - b.line || compareStrings(a.key, b.key),
    );
    diagnostics.push({
      code: 'newly-cyclic-usage',
      theme: bucket.theme,
      themeFile: bucket.themeFile,
      cycleMemberKeys: bucket.cycleMemberKeys,
      upstreamAliases: [...bucket.upstreamAliases].sort(compareStrings),
      usages: sortedUsages,
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.cycleMemberKeys.join('\0'), b.cycleMemberKeys.join('\0')),
  );

  return { comparatorVersion: DESIGN_TOKEN_ALIAS_CYCLE_IMPACT_VERSION, diagnostics };
}
