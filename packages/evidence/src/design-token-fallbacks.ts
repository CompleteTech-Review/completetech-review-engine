/** Offline evaluation of caller-normalized design token fallback chains. */
import { validateDesignTokenReferences, type DesignTokenInput } from './design-token-references.js';

export const DESIGN_TOKEN_FALLBACKS_VERSION = '1.0.0';

const MAX_USAGES = 5_000;
const MAX_FALLBACKS_PER_USAGE = 1_000;
const MAX_TOTAL_CANDIDATES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export type DesignTokenFallbackCandidate =
  | {
      readonly kind: 'reference';
      readonly key: string;
      readonly file: string;
      readonly line: number;
    }
  | {
      readonly kind: 'literal';
      readonly value: string;
      readonly file: string;
      readonly line: number;
    }
  | { readonly kind: 'unsupported'; readonly file: string; readonly line: number };

export interface DesignTokenFallbackUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly fallbacks: readonly DesignTokenFallbackCandidate[];
}

export interface DesignTokenFallbackInput {
  readonly themes: DesignTokenInput['themes'];
  readonly usages: readonly DesignTokenFallbackUsage[];
}

export type DesignTokenFallbackResult =
  | {
      readonly status: 'primary' | 'exhausted';
      readonly theme: string;
      readonly themeFile?: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
    }
  | {
      readonly status: 'fallback';
      readonly theme: string;
      readonly themeFile: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly fallbackIndex: number;
      readonly sourceFile: string;
      readonly sourceLine: number;
      readonly reference: string;
    }
  | {
      readonly status: 'literal-fallback';
      readonly theme: string;
      readonly themeFile: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly fallbackIndex: number;
      readonly sourceFile: string;
      readonly sourceLine: number;
    }
  | {
      readonly status: 'uncertain';
      readonly theme: string;
      readonly themeFile?: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly fallbackIndex?: number;
      readonly sourceFile?: string;
      readonly sourceLine?: number;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function evaluateDesignTokenFallbacks(input: DesignTokenFallbackInput): {
  readonly evaluatorVersion: string;
  readonly results: readonly DesignTokenFallbackResult[];
} {
  if (
    !isObject(input) ||
    !Array.isArray(input.themes) ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }

  const normalizedUsages: DesignTokenFallbackUsage[] = [];
  const referenceUsages: DesignTokenInput['usages'][number][] = [];
  let candidateCount = 0;
  for (const usage of input.usages) {
    if (!isObject(usage) || !Array.isArray(usage.fallbacks)) throw new Error('invalid usage');
    label(usage.theme);
    label(usage.file);
    label(usage.key);
    if (!Number.isSafeInteger(usage.line) || (usage.line as number) < 1)
      throw new Error('invalid line');
    if (usage.fallbacks.length > MAX_FALLBACKS_PER_USAGE) throw new Error('resource limit');
    candidateCount += usage.fallbacks.length + 1;
    if (candidateCount > MAX_TOTAL_CANDIDATES) throw new Error('resource limit');
    const fallbacks: DesignTokenFallbackCandidate[] = [];
    for (const candidate of usage.fallbacks) {
      if (!isObject(candidate)) throw new Error('invalid candidate');
      label(candidate.file);
      if (!Number.isSafeInteger(candidate.line) || (candidate.line as number) < 1)
        throw new Error('invalid line');
      if (candidate.kind === 'reference') {
        label(candidate.key);
        fallbacks.push({
          kind: 'reference',
          key: candidate.key,
          file: candidate.file,
          line: candidate.line as number,
        });
        referenceUsages.push({
          theme: usage.theme,
          file: candidate.file,
          line: candidate.line as number,
          key: candidate.key,
        });
      } else if (candidate.kind === 'literal') {
        label(candidate.value);
        fallbacks.push({
          kind: 'literal',
          value: candidate.value,
          file: candidate.file,
          line: candidate.line as number,
        });
      } else if (candidate.kind === 'unsupported') {
        fallbacks.push({
          kind: 'unsupported',
          file: candidate.file,
          line: candidate.line as number,
        });
      } else throw new Error('invalid candidate');
    }
    const normalized: DesignTokenFallbackUsage = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line as number,
      key: usage.key,
      fallbacks,
    };
    normalizedUsages.push(normalized);
    referenceUsages.push({
      theme: normalized.theme,
      file: normalized.file,
      line: normalized.line,
      key: normalized.key,
    });
  }

  const validation = validateDesignTokenReferences({
    themes: input.themes,
    usages: referenceUsages,
  });
  const failures = new Map<
    string,
    'missing-reference' | 'unknown-reference' | 'unknown-theme' | 'alias-cycle'
  >();
  for (const diagnostic of validation.diagnostics) {
    failures.set(
      JSON.stringify([diagnostic.theme, diagnostic.file, diagnostic.line, diagnostic.key]),
      diagnostic.code,
    );
  }
  const themeFiles = new Map(input.themes.map((theme) => [theme.name, theme.file]));
  const results: DesignTokenFallbackResult[] = [];
  const deduped = new Map<string, DesignTokenFallbackUsage>();
  for (const usage of normalizedUsages) {
    const identity = JSON.stringify([usage.theme, usage.file, usage.line, usage.key]);
    const previous = deduped.get(identity);
    if (previous && JSON.stringify(previous.fallbacks) !== JSON.stringify(usage.fallbacks))
      throw new Error('conflicting usage');
    deduped.set(identity, usage);
  }
  for (const [, usage] of [...deduped].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const themeFile = themeFiles.get(usage.theme);
    const base = {
      theme: usage.theme,
      ...(themeFile !== undefined ? { themeFile } : {}),
      file: usage.file,
      line: usage.line,
      key: usage.key,
    };
    const primaryFailure = failures.get(
      JSON.stringify([usage.theme, usage.file, usage.line, usage.key]),
    );
    if (
      !themeFile ||
      primaryFailure === 'unknown-theme' ||
      primaryFailure === 'unknown-reference'
    ) {
      results.push({ status: 'uncertain', ...base });
      continue;
    }
    const knownBase = { ...base, themeFile };
    if (!primaryFailure) {
      results.push({ status: 'primary', ...knownBase });
      continue;
    }
    let outcome: DesignTokenFallbackResult | undefined;
    let uncertain = false;
    for (let fallbackIndex = 0; fallbackIndex < usage.fallbacks.length; fallbackIndex++) {
      const candidate = usage.fallbacks[fallbackIndex]!;
      const provenance = {
        ...knownBase,
        fallbackIndex,
        sourceFile: candidate.file,
        sourceLine: candidate.line,
      };
      if (candidate.kind === 'literal') {
        outcome = { status: 'literal-fallback', ...provenance };
        break;
      }
      if (candidate.kind === 'unsupported') {
        outcome = { status: 'uncertain', ...provenance };
        break;
      }
      const failure = failures.get(
        JSON.stringify([usage.theme, candidate.file, candidate.line, candidate.key]),
      );
      if (failure === undefined) {
        outcome = { status: 'fallback', ...provenance, reference: candidate.key };
        break;
      }
      if (failure === 'unknown-reference' || failure === 'unknown-theme') {
        outcome = { status: 'uncertain', ...provenance };
        uncertain = true;
        break;
      }
    }
    if (outcome) results.push(outcome);
    else results.push({ status: uncertain ? 'uncertain' : 'exhausted', ...knownBase });
  }
  return { evaluatorVersion: DESIGN_TOKEN_FALLBACKS_VERSION, results };
}
