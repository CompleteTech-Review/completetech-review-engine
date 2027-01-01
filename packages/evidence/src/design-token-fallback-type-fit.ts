/** Offline check of the selected explicit design-token fallback against a consumer type. */
export const DESIGN_TOKEN_FALLBACK_TYPE_FIT_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_FALLBACKS = 1_000;
const MAX_TOTAL_CANDIDATES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenFallbackTypeFitToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
}

export interface DesignTokenFallbackTypeFitTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenFallbackTypeFitToken[];
}

export interface DesignTokenFallbackTypeFitCandidate {
  readonly key: string;
  readonly file: string;
  readonly line: number;
}

export interface DesignTokenFallbackTypeFitUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly type: string;
  readonly fallbacks: readonly DesignTokenFallbackTypeFitCandidate[];
}

export interface DesignTokenFallbackTypeFitInput {
  readonly themes: readonly DesignTokenFallbackTypeFitTheme[];
  readonly usages: readonly DesignTokenFallbackTypeFitUsage[];
}

export type DesignTokenFallbackTypeFitResult =
  | {
      readonly status: 'primary' | 'primary-mismatch';
      readonly theme: string;
      readonly themeFile: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly expectedType: string;
      readonly selectedKey: string;
      readonly actualType: string;
    }
  | {
      readonly status: 'fallback-match' | 'fallback-mismatch';
      readonly theme: string;
      readonly themeFile: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly expectedType: string;
      readonly selectedKey: string;
      readonly actualType: string;
      readonly fallbackIndex: number;
      readonly sourceFile: string;
      readonly sourceLine: number;
    }
  | {
      readonly status: 'exhausted' | 'uncertain';
      readonly theme: string;
      readonly themeFile?: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly expectedType: string;
      readonly fallbackIndex?: number;
      readonly sourceFile?: string;
      readonly sourceLine?: number;
      readonly reason?: 'unknown-theme' | 'unknown-reference' | 'alias-cycle' | 'missing-type';
    };

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, { readonly alias?: string; readonly type?: string }>;
}

type Resolution =
  | { readonly status: 'resolved'; readonly terminalKey: string; readonly type: string }
  | { readonly status: 'missing-type'; readonly terminalKey: string }
  | {
      readonly status: 'missing-reference' | 'unknown-reference' | 'alias-cycle';
      readonly reference: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function resolve(theme: NormalizedTheme, key: string, budget: { steps: number }): Resolution {
  const visited = new Set<string>();
  let current = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(current)) return { status: 'alias-cycle', reference: current };
    const token = theme.tokens.get(current);
    if (!token) {
      return {
        status: theme.complete ? 'missing-reference' : 'unknown-reference',
        reference: current,
      };
    }
    visited.add(current);
    if (token.alias !== undefined) {
      current = token.alias;
    } else if (token.type === undefined) {
      return { status: 'missing-type', terminalKey: current };
    } else {
      return { status: 'resolved', terminalKey: current, type: token.type };
    }
  }
}

export function evaluateDesignTokenFallbackTypeFit(input: DesignTokenFallbackTypeFitInput): {
  readonly evaluatorVersion: string;
  readonly results: readonly DesignTokenFallbackTypeFitResult[];
} {
  if (
    !isObject(input) ||
    !Array.isArray(input.themes) ||
    input.themes.length > MAX_THEMES ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  )
    throw new Error('invalid input');

  let characters = 0;
  let tokenCount = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }

  const themes = new Map<string, NormalizedTheme>();
  for (const theme of input.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, { alias?: string; type?: string }>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      label(token.key);
      if (token.alias !== undefined) label(token.alias);
      if (token.type !== undefined) label(token.type);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.type !== undefined ? { type: token.type } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }

  const usages = new Map<string, DesignTokenFallbackTypeFitUsage>();
  let candidateCount = input.usages.length;
  for (const usage of input.usages) {
    if (
      !isObject(usage) ||
      !Array.isArray(usage.fallbacks) ||
      usage.fallbacks.length > MAX_FALLBACKS
    )
      throw new Error('invalid usage');
    label(usage.theme);
    label(usage.file);
    label(usage.key);
    label(usage.type);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1)
      throw new Error('invalid line');
    candidateCount += usage.fallbacks.length;
    if (candidateCount > MAX_TOTAL_CANDIDATES) throw new Error('resource limit');
    const fallbacks: DesignTokenFallbackTypeFitCandidate[] = [];
    for (const candidate of usage.fallbacks) {
      if (!isObject(candidate)) throw new Error('invalid fallback');
      label(candidate.key);
      label(candidate.file);
      if (
        typeof candidate.line !== 'number' ||
        !Number.isSafeInteger(candidate.line) ||
        candidate.line < 1
      )
        throw new Error('invalid line');
      fallbacks.push({ key: candidate.key, file: candidate.file, line: candidate.line });
    }
    const normalized: DesignTokenFallbackTypeFitUsage = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      type: usage.type,
      fallbacks,
    };
    const identity = JSON.stringify([
      normalized.theme,
      normalized.file,
      normalized.line,
      normalized.key,
    ]);
    const prior = usages.get(identity);
    if (prior && JSON.stringify(prior) !== JSON.stringify(normalized))
      throw new Error('conflicting usage');
    usages.set(identity, normalized);
  }

  const results: DesignTokenFallbackTypeFitResult[] = [];
  const budget = { steps: 0 };
  for (const [, usage] of [...usages].sort(([a], [b]) => compareStrings(a, b))) {
    const theme = themes.get(usage.theme);
    const base = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      expectedType: usage.type,
    };
    if (!theme) {
      results.push({ status: 'uncertain', ...base, reason: 'unknown-theme' });
      continue;
    }
    const themeBase = { ...base, themeFile: theme.file };
    const primary = resolve(theme, usage.key, budget);
    if (primary.status === 'resolved') {
      results.push({
        status: primary.type === usage.type ? 'primary' : 'primary-mismatch',
        ...themeBase,
        selectedKey: primary.terminalKey,
        actualType: primary.type,
      });
      continue;
    }
    if (primary.status !== 'missing-reference') {
      results.push({
        status: 'uncertain',
        ...themeBase,
        reason: primary.status,
      });
      continue;
    }

    let result: DesignTokenFallbackTypeFitResult | undefined;
    for (let index = 0; index < usage.fallbacks.length; index++) {
      const candidate = usage.fallbacks[index]!;
      const resolved = resolve(theme, candidate.key, budget);
      if (resolved.status === 'missing-reference') continue;
      if (resolved.status !== 'resolved') {
        result = {
          status: 'uncertain',
          ...themeBase,
          fallbackIndex: index,
          sourceFile: candidate.file,
          sourceLine: candidate.line,
          reason: resolved.status,
        };
        break;
      }
      result = {
        status: resolved.type === usage.type ? 'fallback-match' : 'fallback-mismatch',
        ...themeBase,
        selectedKey: resolved.terminalKey,
        actualType: resolved.type,
        fallbackIndex: index,
        sourceFile: candidate.file,
        sourceLine: candidate.line,
      };
      break;
    }
    results.push(result ?? { status: 'exhausted', ...themeBase });
  }
  return { evaluatorVersion: DESIGN_TOKEN_FALLBACK_TYPE_FIT_VERSION, results };
}
