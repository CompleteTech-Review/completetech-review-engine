/** Offline comparison of caller-resolved i18next context lookup candidates. */
import { I18NEXT_CONTEXT_COVERAGE_LIMITS } from './i18next-context-coverage.js';

export const I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION = '1.0.0';

export interface I18nextContextFallbackCandidate {
  readonly locale: string;
  readonly namespace: string;
  readonly context?: string;
  /** Exact key after the caller's i18next key/context resolution. */
  readonly key: string;
  readonly before: 'available' | 'missing' | 'unresolved';
  readonly after: 'available' | 'missing' | 'unresolved';
}

export interface I18nextContextFallbackLanguageInput {
  readonly requestedLocale: string;
  /** Ordered lookup candidates, from highest to lowest precedence. */
  readonly candidates: readonly I18nextContextFallbackCandidate[];
}

export interface I18nextContextFallbackSelection {
  readonly locale: string;
  readonly namespace: string;
  readonly key: string;
  readonly context?: string;
}

export interface I18nextContextFallbackLanguageResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'changed' | 'unchanged' | 'inconclusive';
  readonly classification:
    'fallback-language-selected' | 'other-selection-change' | 'unchanged' | 'unresolved';
  readonly before: I18nextContextFallbackSelection | null;
  readonly after: I18nextContextFallbackSelection | null;
  readonly cause?: I18nextContextFallbackSelection;
  readonly sameLanguageGenericBypassed: boolean;
}

type Candidate = I18nextContextFallbackCandidate;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function identity(candidate: Candidate): string {
  return JSON.stringify([
    candidate.locale,
    candidate.namespace,
    candidate.context ?? null,
    candidate.key,
  ]);
}

function selection(candidate: Candidate): I18nextContextFallbackSelection {
  return {
    locale: candidate.locale,
    namespace: candidate.namespace,
    key: candidate.key,
    ...(candidate.context !== undefined ? { context: candidate.context } : {}),
  };
}

function select(
  candidates: readonly Candidate[],
  side: 'before' | 'after',
):
  | { readonly candidate: Candidate; readonly index: number }
  | { readonly unresolved: true }
  | undefined {
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    if (candidate[side] === 'unresolved') return { unresolved: true };
    if (candidate[side] === 'available') return { candidate, index };
  }
  return undefined;
}

function normalizeCandidates(raw: unknown): Candidate[] {
  denseArray(raw);
  if (raw.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxKeysPerNamespace)
    throw new Error('resource limit');
  const unique = new Map<string, Candidate>();
  let characters = 0;
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const locale = boundedString(item.locale);
    const namespace = boundedString(item.namespace);
    const key = boundedString(item.key, true);
    const context = item.context === undefined ? undefined : boundedString(item.context, true);
    if (
      !['available', 'missing', 'unresolved'].includes(String(item.before)) ||
      !['available', 'missing', 'unresolved'].includes(String(item.after))
    )
      throw new Error('invalid input');
    characters += locale.length + namespace.length + key.length + (context?.length ?? 0);
    if (characters > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    const candidate: Candidate = {
      locale,
      namespace,
      key,
      ...(context !== undefined ? { context } : {}),
      before: item.before as Candidate['before'],
      after: item.after as Candidate['after'],
    };
    const candidateIdentity = identity(candidate);
    if (!unique.has(candidateIdentity)) unique.set(candidateIdentity, candidate);
  }
  return [...unique.values()];
}

export function compareI18nextContextFallbackLanguage(
  input: I18nextContextFallbackLanguageInput,
): I18nextContextFallbackLanguageResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const requestedLocale = boundedString(input.requestedLocale);
  const candidates = normalizeCandidates(input.candidates);
  const before = select(candidates, 'before');
  const after = select(candidates, 'after');
  const unresolved = 'unresolved' in (before ?? {}) || 'unresolved' in (after ?? {});
  if (unresolved) {
    return {
      validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      classification: 'unresolved',
      before: before && !('unresolved' in before) ? selection(before.candidate) : null,
      after: after && !('unresolved' in after) ? selection(after.candidate) : null,
      sameLanguageGenericBypassed: false,
    };
  }
  if (!before && !after) {
    return {
      validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'unchanged',
      classification: 'unchanged',
      before: null,
      after: null,
      sameLanguageGenericBypassed: false,
    };
  }
  if (!before || !after) {
    return {
      validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'changed',
      classification: 'other-selection-change',
      before: before && 'candidate' in before ? selection(before.candidate) : null,
      after: after && 'candidate' in after ? selection(after.candidate) : null,
      sameLanguageGenericBypassed: false,
    };
  }
  if (!('candidate' in before) || !('candidate' in after)) throw new Error('invalid state');
  const beforeSelection = before ? selection(before.candidate) : null;
  const afterSelection = after ? selection(after.candidate) : null;
  if (!before || !after || identity(before.candidate) === identity(after.candidate)) {
    return {
      validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'unchanged',
      classification: 'unchanged',
      before: beforeSelection,
      after: afterSelection,
      sameLanguageGenericBypassed: false,
    };
  }

  const causeCandidate = candidates.find(
    (candidate, index) =>
      index < after.index &&
      candidate.locale === requestedLocale &&
      candidate.context !== undefined &&
      candidate.before === 'available' &&
      candidate.after === 'missing' &&
      candidate.namespace === after.candidate.namespace &&
      candidate.key === after.candidate.key,
  );
  const bypassed =
    causeCandidate !== undefined &&
    candidates.some(
      (candidate, index) =>
        index > candidates.indexOf(causeCandidate) &&
        index > after.index &&
        candidate.locale === requestedLocale &&
        candidate.context === undefined &&
        candidate.namespace === after.candidate.namespace &&
        candidate.key === after.candidate.key &&
        candidate.after === 'available',
    );
  const fallbackSelection = after.candidate.locale !== requestedLocale;
  return {
    validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
    evidenceLevel: 'static_tool',
    status: 'changed',
    classification:
      fallbackSelection && causeCandidate ? 'fallback-language-selected' : 'other-selection-change',
    before: beforeSelection,
    after: afterSelection,
    ...(fallbackSelection && causeCandidate ? { cause: selection(causeCandidate) } : {}),
    sameLanguageGenericBypassed: bypassed,
  };
}
