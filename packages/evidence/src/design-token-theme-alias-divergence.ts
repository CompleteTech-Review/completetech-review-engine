/** Offline comparison of cross-theme semantic terminal equivalence for design token aliases. */
export const DESIGN_TOKEN_THEME_ALIAS_DIVERGENCE_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_REQUIRED_THEMES = 500;
const MAX_SHARED_KEYS = 5_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenThemeAliasLocation {
  readonly file: string;
  readonly line: number;
}

export interface DesignTokenThemeAliasToken {
  readonly key: string;
  readonly alias?: string;
  readonly line: number;
}

export interface DesignTokenThemeAliasTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenThemeAliasToken[];
}

export interface DesignTokenThemeAliasInventory {
  readonly themes: readonly DesignTokenThemeAliasTheme[];
}

export interface DesignTokenThemeAliasUsage {
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenThemeAliasDivergenceInput {
  readonly before: DesignTokenThemeAliasInventory;
  readonly after: DesignTokenThemeAliasInventory;
  readonly requiredThemes: readonly string[];
  readonly sharedKeys: readonly string[];
  readonly usages: readonly DesignTokenThemeAliasUsage[];
}

export interface DesignTokenThemeAliasEquivalenceGroup {
  readonly terminalKey: string;
  readonly themes: readonly string[];
}

export interface DesignTokenThemeAliasPathDetail {
  readonly theme: string;
  readonly beforeTerminalKey: string;
  readonly beforeChain: readonly string[];
  readonly beforeDeclaration: DesignTokenThemeAliasLocation;
  readonly beforeTerminalDeclaration: DesignTokenThemeAliasLocation;
  readonly afterTerminalKey: string;
  readonly afterChain: readonly string[];
  readonly afterDeclaration: DesignTokenThemeAliasLocation;
  readonly afterTerminalDeclaration: DesignTokenThemeAliasLocation;
}

export interface DesignTokenThemeAliasDivergenceDiagnostic {
  readonly code: 'theme-alias-divergence';
  readonly key: string;
  readonly beforeTerminalKey: string;
  readonly afterGroups: readonly DesignTokenThemeAliasEquivalenceGroup[];
  readonly divergentThemes: readonly string[];
  readonly usages: readonly DesignTokenThemeAliasLocation[];
  readonly paths: readonly DesignTokenThemeAliasPathDetail[];
}

export interface DesignTokenThemeAliasUnresolvedDiagnostic {
  readonly code: 'unresolved-chain';
  readonly reason: 'unknown-theme' | 'incomplete-theme' | 'missing-reference' | 'alias-cycle';
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly key: string;
  readonly reference?: string;
  readonly declaration?: DesignTokenThemeAliasLocation;
}

export type DesignTokenThemeAliasDiagnostic =
  DesignTokenThemeAliasDivergenceDiagnostic | DesignTokenThemeAliasUnresolvedDiagnostic;

export interface DesignTokenThemeAliasDivergenceResult {
  readonly comparatorVersion: string;
  readonly conclusive: boolean;
  readonly diagnostics: readonly DesignTokenThemeAliasDiagnostic[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly line: number;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

interface ResolvedChain {
  readonly terminalKey: string;
  readonly chain: readonly string[];
  readonly declaration: DesignTokenThemeAliasLocation;
  readonly terminalDeclaration: DesignTokenThemeAliasLocation;
}

interface UnresolvedChain {
  readonly reason: DesignTokenThemeAliasUnresolvedDiagnostic['reason'];
  readonly reference?: string;
  readonly declaration?: DesignTokenThemeAliasLocation;
}

type Resolution = ResolvedChain | UnresolvedChain;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function checkLine(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('invalid line');
  }
}

function buildInventory(
  inventory: DesignTokenThemeAliasInventory,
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
      checkLine(token.line);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        line: token.line,
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveInTheme(
  themes: Map<string, NormalizedTheme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): Resolution {
  const theme = themes.get(themeName);
  if (!theme) return { reason: 'unknown-theme' };
  if (!theme.complete) return { reason: 'incomplete-theme' };

  const startToken = theme.tokens.get(key);
  if (!startToken) return { reason: 'missing-reference', reference: key };

  const visited = new Set<string>();
  const chain: string[] = [];
  let current = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    const token = theme.tokens.get(current);
    if (visited.has(current)) {
      return {
        reason: 'alias-cycle',
        reference: current,
        declaration: { file: theme.file, line: token!.line },
      };
    }
    if (!token) {
      return { reason: 'missing-reference', reference: current };
    }
    visited.add(current);
    chain.push(current);
    if (token.alias === undefined) {
      return {
        terminalKey: current,
        chain,
        declaration: { file: theme.file, line: startToken.line },
        terminalDeclaration: { file: theme.file, line: token.line },
      };
    }
    current = token.alias;
  }
}

function buildGroups(
  resolutions: ReadonlyMap<string, ResolvedChain>,
): DesignTokenThemeAliasEquivalenceGroup[] {
  const byTerminal = new Map<string, string[]>();
  for (const [themeName, resolved] of resolutions) {
    const members = byTerminal.get(resolved.terminalKey);
    if (members) members.push(themeName);
    else byTerminal.set(resolved.terminalKey, [themeName]);
  }
  return [...byTerminal.entries()]
    .map(([terminalKey, themes]) => ({
      terminalKey,
      themes: [...themes].sort(compareText),
    }))
    .sort((left, right) => compareText(left.terminalKey, right.terminalKey));
}

function findDivergentThemes(
  beforeTerminalKey: string,
  afterGroups: readonly DesignTokenThemeAliasEquivalenceGroup[],
): string[] {
  const singletonGroups = afterGroups.filter((group) => group.themes.length === 1);
  if (singletonGroups.length === 1 && afterGroups.length === 2) {
    const largerGroup = afterGroups.find((group) => group.themes.length > 1);
    if (largerGroup) return [...singletonGroups[0]!.themes];
  }
  const movedAway: string[] = [];
  for (const group of afterGroups) {
    if (group.terminalKey !== beforeTerminalKey) movedAway.push(...group.themes);
  }
  return movedAway.sort(compareText);
}

/**
 * Compares cross-theme semantic terminal equivalence groups before and after a revision
 * for caller-designated shared keys that are actually used.
 */
export function compareDesignTokenThemeAliasDivergence(
  input: DesignTokenThemeAliasDivergenceInput,
): DesignTokenThemeAliasDivergenceResult {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.requiredThemes) ||
    input.requiredThemes.length > MAX_REQUIRED_THEMES ||
    !Array.isArray(input.sharedKeys) ||
    input.sharedKeys.length > MAX_SHARED_KEYS ||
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

  const requiredSet = new Set<string>();
  for (const themeName of input.requiredThemes) {
    checkLabel(themeName);
    if (requiredSet.has(themeName)) throw new Error('duplicate required theme');
    requiredSet.add(themeName);
  }
  const requiredThemes = [...requiredSet].sort(compareText);

  const sharedKeySet = new Set<string>();
  for (const key of input.sharedKeys) {
    checkLabel(key);
    if (sharedKeySet.has(key)) throw new Error('duplicate shared key');
    sharedKeySet.add(key);
  }

  const usagesByKey = new Map<string, Map<string, DesignTokenThemeAliasLocation>>();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.file);
    checkLabel(usage.key);
    checkLine(usage.line);
    if (!sharedKeySet.has(usage.key)) continue;
    let locations = usagesByKey.get(usage.key);
    if (!locations) {
      locations = new Map();
      usagesByKey.set(usage.key, locations);
    }
    locations.set(JSON.stringify([usage.file, usage.line]), { file: usage.file, line: usage.line });
  }

  const diagnostics: DesignTokenThemeAliasDiagnostic[] = [];
  const budget = { steps: 0 };
  let conclusive = true;

  for (const key of [...usagesByKey.keys()].sort(compareText)) {
    const beforeResolved = new Map<string, ResolvedChain>();
    const afterResolved = new Map<string, ResolvedChain>();
    let hasUnresolved = false;

    for (const themeName of requiredThemes) {
      const beforeResult = resolveInTheme(beforeThemes, themeName, key, budget);
      if ('reason' in beforeResult) {
        hasUnresolved = true;
        conclusive = false;
        const theme = beforeThemes.get(themeName);
        diagnostics.push({
          code: 'unresolved-chain',
          reason: beforeResult.reason,
          side: 'before',
          theme: themeName,
          ...(theme ? { themeFile: theme.file } : {}),
          key,
          ...(beforeResult.reference !== undefined ? { reference: beforeResult.reference } : {}),
          ...(beforeResult.declaration ? { declaration: beforeResult.declaration } : {}),
        });
      } else {
        beforeResolved.set(themeName, beforeResult);
      }

      const afterResult = resolveInTheme(afterThemes, themeName, key, budget);
      if ('reason' in afterResult) {
        hasUnresolved = true;
        conclusive = false;
        const theme = afterThemes.get(themeName);
        diagnostics.push({
          code: 'unresolved-chain',
          reason: afterResult.reason,
          side: 'after',
          theme: themeName,
          ...(theme ? { themeFile: theme.file } : {}),
          key,
          ...(afterResult.reference !== undefined ? { reference: afterResult.reference } : {}),
          ...(afterResult.declaration ? { declaration: afterResult.declaration } : {}),
        });
      } else {
        afterResolved.set(themeName, afterResult);
      }
    }

    if (hasUnresolved) continue;

    const beforeGroups = buildGroups(beforeResolved);
    const afterGroups = buildGroups(afterResolved);

    // Pre-existing divergence or continued equivalence is not a newly divergent path.
    if (beforeGroups.length !== 1 || afterGroups.length <= 1) continue;

    const beforeTerminalKey = beforeGroups[0]!.terminalKey;
    const usages = [...usagesByKey.get(key)!.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([, location]) => location);

    const paths: DesignTokenThemeAliasPathDetail[] = requiredThemes.map((themeName) => {
      const beforePath = beforeResolved.get(themeName)!;
      const afterPath = afterResolved.get(themeName)!;
      return {
        theme: themeName,
        beforeTerminalKey: beforePath.terminalKey,
        beforeChain: beforePath.chain,
        beforeDeclaration: beforePath.declaration,
        beforeTerminalDeclaration: beforePath.terminalDeclaration,
        afterTerminalKey: afterPath.terminalKey,
        afterChain: afterPath.chain,
        afterDeclaration: afterPath.declaration,
        afterTerminalDeclaration: afterPath.terminalDeclaration,
      };
    });

    diagnostics.push({
      code: 'theme-alias-divergence',
      key,
      beforeTerminalKey,
      afterGroups,
      divergentThemes: findDivergentThemes(beforeTerminalKey, afterGroups),
      usages,
      paths,
    });
  }

  return {
    comparatorVersion: DESIGN_TOKEN_THEME_ALIAS_DIVERGENCE_VERSION,
    conclusive,
    diagnostics,
  };
}
