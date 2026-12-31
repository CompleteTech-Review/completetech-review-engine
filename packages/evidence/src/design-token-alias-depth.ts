/** Offline comparison of resolved design token alias chain depths. */
export const DESIGN_TOKEN_ALIAS_DEPTH_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenAliasDepthToken {
  readonly key: string;
  readonly alias?: string;
}

export interface DesignTokenAliasDepthTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenAliasDepthToken[];
}

export interface DesignTokenAliasDepthInventory {
  readonly themes: readonly DesignTokenAliasDepthTheme[];
}

export interface DesignTokenAliasDepthUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface DesignTokenAliasDepthInput {
  readonly maxDepth: number;
  readonly before: DesignTokenAliasDepthInventory;
  readonly after: DesignTokenAliasDepthInventory;
  readonly usages: readonly DesignTokenAliasDepthUsage[];
}

export interface DesignTokenAliasDepthExceededDiagnostic {
  readonly code: 'alias-depth-exceeded';
  readonly theme: string;
  readonly themeFile: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly maxDepth: number;
  readonly beforeDepth: number;
  readonly afterDepth: number;
  readonly beforeTerminalKey: string;
  readonly afterTerminalKey: string;
}

export interface DesignTokenAliasDepthUnresolvedDiagnostic {
  readonly code: 'unresolved-chain';
  readonly reason: 'unknown-theme' | 'incomplete-theme' | 'missing-reference' | 'alias-cycle';
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

export type DesignTokenAliasDepthDiagnostic =
  DesignTokenAliasDepthExceededDiagnostic | DesignTokenAliasDepthUnresolvedDiagnostic;

type Resolution =
  | { readonly terminalKey: string; readonly depth: number }
  | {
      readonly reason: DesignTokenAliasDepthUnresolvedDiagnostic['reason'];
      readonly reference?: string;
    };

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, string | undefined>;
  readonly memo: Map<string, Resolution>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function buildInventory(
  inventory: DesignTokenAliasDepthInventory,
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
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens, memo: new Map() });
  }
  return themes;
}

function resolve(
  themes: Map<string, NormalizedTheme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): Resolution {
  const theme = themes.get(themeName);
  if (!theme) return { reason: 'unknown-theme' };
  if (!theme.complete) return { reason: 'incomplete-theme' };

  const path: string[] = [];
  const pathIndex = new Map<string, number>();
  let reference = key;

  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');

    const cached = theme.memo.get(reference);
    if (cached !== undefined) {
      if ('terminalKey' in cached) {
        for (let i = path.length - 1; i >= 0; i -= 1) {
          theme.memo.set(path[i]!, {
            terminalKey: cached.terminalKey,
            depth: cached.depth + (path.length - i),
          });
        }
        return { terminalKey: cached.terminalKey, depth: cached.depth + path.length };
      }
      for (const node of path) {
        theme.memo.set(node, cached);
      }
      return cached;
    }

    const cycleStart = pathIndex.get(reference);
    if (cycleStart !== undefined) {
      for (let i = path.length - 1; i >= cycleStart; i -= 1) {
        const node = path[i]!;
        theme.memo.set(node, { reason: 'alias-cycle', reference: node });
      }
      const stemResult: Resolution = { reason: 'alias-cycle', reference };
      for (let i = 0; i < cycleStart; i += 1) {
        theme.memo.set(path[i]!, stemResult);
      }
      return cycleStart === 0 ? { reason: 'alias-cycle', reference } : stemResult;
    }

    if (!theme.tokens.has(reference)) {
      const missingResult: Resolution = { reason: 'missing-reference', reference };
      for (const node of path) {
        theme.memo.set(node, missingResult);
      }
      return missingResult;
    }

    pathIndex.set(reference, path.length);
    path.push(reference);

    const alias = theme.tokens.get(reference);
    if (alias === undefined) {
      for (let i = path.length - 1; i >= 0; i -= 1) {
        theme.memo.set(path[i]!, { terminalKey: reference, depth: path.length - 1 - i });
      }
      return { terminalKey: reference, depth: path.length - 1 };
    }

    reference = alias;
  }
}

export function compareDesignTokenAliasDepth(input: DesignTokenAliasDepthInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly DesignTokenAliasDepthDiagnostic[];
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
  if (
    typeof input.maxDepth !== 'number' ||
    !Number.isSafeInteger(input.maxDepth) ||
    input.maxDepth < 0
  ) {
    throw new Error('invalid maxDepth');
  }
  const { maxDepth } = input;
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

  const usages = new Map<string, DesignTokenAliasDepthUsage>();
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

  const diagnostics: DesignTokenAliasDepthDiagnostic[] = [];
  const budget = { steps: 0 };
  const reportUnresolved = (
    usage: DesignTokenAliasDepthUsage,
    side: 'before' | 'after',
    unresolved: Extract<Resolution, { readonly reason: string }>,
  ): void => {
    const theme = (side === 'before' ? beforeThemes : afterThemes).get(usage.theme);
    diagnostics.push({
      code: 'unresolved-chain',
      reason: unresolved.reason,
      side,
      theme: usage.theme,
      ...(theme ? { themeFile: theme.file } : {}),
      file: usage.file,
      line: usage.line,
      key: usage.key,
      ...('reference' in unresolved && unresolved.reference
        ? { reference: unresolved.reference }
        : {}),
    });
  };

  for (const [, usage] of [...usages].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const before = resolve(beforeThemes, usage.theme, usage.key, budget);
    const after = resolve(afterThemes, usage.theme, usage.key, budget);
    if ('reason' in before) {
      reportUnresolved(usage, 'before', before);
      continue;
    }
    if ('reason' in after) {
      reportUnresolved(usage, 'after', after);
      continue;
    }
    if (before.depth <= maxDepth && after.depth > maxDepth) {
      diagnostics.push({
        code: 'alias-depth-exceeded',
        theme: usage.theme,
        themeFile: afterThemes.get(usage.theme)!.file,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        maxDepth,
        beforeDepth: before.depth,
        afterDepth: after.depth,
        beforeTerminalKey: before.terminalKey,
        afterTerminalKey: after.terminalKey,
      });
    }
  }

  return { comparatorVersion: DESIGN_TOKEN_ALIAS_DEPTH_VERSION, diagnostics };
}
