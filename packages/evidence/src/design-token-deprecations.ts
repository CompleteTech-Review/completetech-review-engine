/** Offline comparison of caller-normalized design token usages and deprecation metadata. */
export const DESIGN_TOKEN_DEPRECATIONS_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenDeprecationSnapshot {
  readonly themes: readonly {
    readonly name: string;
    readonly file: string;
    readonly complete: boolean;
    readonly tokens: readonly {
      readonly key: string;
      readonly alias?: string;
      readonly deprecated?: boolean;
    }[];
  }[];
  readonly usages: readonly {
    readonly usageId: string;
    readonly theme: string;
    readonly file: string;
    readonly line: number;
    readonly key: string;
  }[];
}

export type DesignTokenDeprecationUnresolvedCode =
  'unknown-theme' | 'incomplete-theme' | 'missing-reference' | 'unknown-reference' | 'alias-cycle';

export interface DesignTokenDeprecationFinding {
  readonly usageId: string;
  readonly status: 'new-use' | 'newly-deprecated' | 'preexisting' | 'unresolved';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly deprecatedKey?: string;
  readonly unresolvedCode?: DesignTokenDeprecationUnresolvedCode;
}

export interface DesignTokenDeprecationResult {
  readonly comparatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly findings: readonly DesignTokenDeprecationFinding[];
  readonly unknownThemes: readonly { readonly side: 'before' | 'head'; readonly usageId: string }[];
  readonly incompleteInventory: readonly {
    readonly side: 'before' | 'head';
    readonly theme: string;
    readonly file: string;
  }[];
}

interface Token {
  readonly alias?: string;
  readonly deprecated: boolean;
}
interface Theme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, Token>;
}
interface Usage {
  readonly usageId: string;
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}
type Resolution =
  | { readonly ok: true; readonly deprecatedKey?: string }
  | { readonly ok: false; readonly code: DesignTokenDeprecationUnresolvedCode };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeSnapshot(
  snapshot: DesignTokenDeprecationSnapshot,
  checkLabel: (value: unknown) => asserts value is string,
): { themes: Map<string, Theme>; usages: Map<string, Usage> } {
  if (
    !isObject(snapshot) ||
    !Array.isArray(snapshot.themes) ||
    snapshot.themes.length > MAX_THEMES ||
    !Array.isArray(snapshot.usages) ||
    snapshot.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }
  const themes = new Map<string, Theme>();
  let tokenCount = 0;
  for (const theme of snapshot.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, Token>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.deprecated !== undefined && typeof token.deprecated !== 'boolean')
        throw new Error('invalid token');
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        deprecated: token.deprecated === true,
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  const usages = new Map<string, Usage>();
  for (const usage of snapshot.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.usageId);
    checkLabel(usage.theme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1)
      throw new Error('invalid line');
    if (usages.has(usage.usageId)) throw new Error('duplicate usage identity');
    usages.set(usage.usageId, {
      usageId: usage.usageId,
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
    });
  }
  return { themes, usages };
}

function resolve(
  themeMap: Map<string, Theme>,
  usage: Usage,
  budget: { steps: number },
): Resolution {
  const theme = themeMap.get(usage.theme);
  if (!theme) return { ok: false, code: 'unknown-theme' };
  if (!theme.complete) return { ok: false, code: 'incomplete-theme' };
  const visited = new Set<string>();
  let key = usage.key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(key)) return { ok: false, code: 'alias-cycle' };
    const token = theme.tokens.get(key);
    if (!token)
      return { ok: false, code: theme.complete ? 'missing-reference' : 'unknown-reference' };
    if (token.deprecated) return { ok: true, deprecatedKey: key };
    visited.add(key);
    if (token.alias === undefined)
      return theme.complete ? { ok: true } : { ok: false, code: 'incomplete-theme' };
    key = token.alias;
  }
}

/** Compare stable usage identities across two revisions; line movement does not change identity. */
export function compareDesignTokenDeprecations(
  before: DesignTokenDeprecationSnapshot,
  head: DesignTokenDeprecationSnapshot,
): DesignTokenDeprecationResult {
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  const prior = normalizeSnapshot(before, checkLabel);
  const current = normalizeSnapshot(head, checkLabel);
  const budget = { steps: 0 };
  const findings: DesignTokenDeprecationFinding[] = [];
  for (const [usageId, usage] of [...current.usages].sort(([a], [b]) => compareText(a, b))) {
    const now = resolve(current.themes, usage, budget);
    if (!now.ok) {
      findings.push({
        usageId,
        status: 'unresolved',
        theme: usage.theme,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        unresolvedCode: now.code,
      });
      continue;
    }
    if (now.deprecatedKey === undefined) continue;
    const oldUsage = prior.usages.get(usageId);
    if (!oldUsage) {
      findings.push({
        usageId,
        status: 'new-use',
        theme: usage.theme,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        deprecatedKey: now.deprecatedKey,
      });
      continue;
    }
    const old = resolve(prior.themes, oldUsage, budget);
    if (!old.ok) {
      findings.push({
        usageId,
        status: 'unresolved',
        theme: usage.theme,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        deprecatedKey: now.deprecatedKey,
        unresolvedCode: old.code,
      });
      continue;
    }
    findings.push({
      usageId,
      status: old.deprecatedKey === undefined ? 'newly-deprecated' : 'preexisting',
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      deprecatedKey: now.deprecatedKey,
    });
  }
  const unknownThemes: { side: 'before' | 'head'; usageId: string }[] = [];
  for (const [side, snapshot] of [
    ['before', before],
    ['head', head],
  ] as const) {
    const names = new Set(snapshot.themes.map((theme) => theme.name));
    for (const usage of snapshot.usages)
      if (!names.has(usage.theme)) unknownThemes.push({ side, usageId: usage.usageId });
  }
  unknownThemes.sort((a, b) => compareText(a.side, b.side) || compareText(a.usageId, b.usageId));
  const incompleteInventory: { side: 'before' | 'head'; theme: string; file: string }[] = [];
  for (const [side, snapshot] of [
    ['before', before],
    ['head', head],
  ] as const) {
    for (const theme of snapshot.themes)
      if (!theme.complete) incompleteInventory.push({ side, theme: theme.name, file: theme.file });
  }
  incompleteInventory.sort(
    (a, b) =>
      compareText(a.side, b.side) || compareText(a.theme, b.theme) || compareText(a.file, b.file),
  );
  return {
    comparatorVersion: DESIGN_TOKEN_DEPRECATIONS_VERSION,
    evidenceCeiling: 'static_tool',
    findings,
    unknownThemes,
    incompleteInventory,
  };
}
