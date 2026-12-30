/** Finds removed static i18next nesting targets in caller supplied snapshots. */
import { I18NEXT_NESTING_CYCLE_LIMITS, type I18nextResourceKey } from './i18next-nesting-cycles.js';

export const I18NEXT_DANGLING_NESTING_VERSION = '1.0.0';
export const I18NEXT_DANGLING_NESTING_LIMITS = {
  maxKeys: 20_000,
  maxEdges: 100_000,
  maxCandidatesPerEdge: 32,
  maxTotalCharacters: 2_000_000,
} as const;

export interface I18nextDanglingSnapshot {
  readonly keys: readonly I18nextResourceKey[];
  /** Locales whose entire relevant resource inventory is represented by keys. */
  readonly completeLocales: readonly string[];
}

export type I18nextDanglingReference =
  | {
      readonly from: I18nextResourceKey;
      readonly kind: 'static';
      /** Caller-resolved lookup order, starting with the statically named target. */
      readonly candidates: readonly I18nextResourceKey[];
    }
  | { readonly from: I18nextResourceKey; readonly kind: 'dynamic' };

export interface I18nextDanglingNestingInput {
  readonly base: I18nextDanglingSnapshot;
  readonly head: I18nextDanglingSnapshot;
  /** Static references from retained base translations. */
  readonly references: readonly I18nextDanglingReference[];
}

export interface I18nextDanglingFinding {
  readonly from: I18nextResourceKey;
  readonly target: I18nextResourceKey;
  /** All caller-supplied candidates, in resolution order. */
  readonly candidates: readonly I18nextResourceKey[];
}

export interface I18nextDanglingNestingResult {
  readonly validatorVersion: typeof I18NEXT_DANGLING_NESTING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly ('dynamic-reference' | 'incomplete-inventory')[];
  readonly dangling: readonly I18nextDanglingFinding[];
}

type Identity = { readonly id: string; readonly key: I18nextResourceKey };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function readIdentity(raw: unknown, budget: { chars: number }): Identity {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_NESTING_CYCLE_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_NESTING_CYCLE_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  dense(keyPath);
  if (!keyPath.length || keyPath.length > I18NEXT_NESTING_CYCLE_LIMITS.maxPathSegments)
    throw new Error('invalid input');
  const path: string[] = [];
  for (const segment of keyPath) {
    if (
      typeof segment !== 'string' ||
      !segment ||
      segment.length > I18NEXT_NESTING_CYCLE_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    budget.chars += segment.length;
    path.push(segment);
  }
  budget.chars += locale.length + namespace.length;
  if (budget.chars > I18NEXT_DANGLING_NESTING_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  const key = { locale, namespace, keyPath: path };
  return { id: JSON.stringify([locale, namespace, path]), key };
}

function snapshot(
  raw: unknown,
  budget: { chars: number },
): {
  keys: Map<string, I18nextResourceKey>;
  completeLocales: Set<string>;
} {
  if (!plain(raw)) throw new Error('invalid input');
  dense(raw.keys);
  dense(raw.completeLocales);
  if (raw.keys.length > I18NEXT_DANGLING_NESTING_LIMITS.maxKeys) throw new Error('resource limit');
  const keys = new Map<string, I18nextResourceKey>();
  for (const item of raw.keys) {
    const parsed = readIdentity(item, budget);
    if (keys.has(parsed.id)) throw new Error('invalid input');
    keys.set(parsed.id, parsed.key);
  }
  const completeLocales = new Set<string>();
  for (const locale of raw.completeLocales) {
    if (
      typeof locale !== 'string' ||
      !locale.trim() ||
      locale.length > I18NEXT_NESTING_CYCLE_LIMITS.maxLocaleLength ||
      completeLocales.has(locale)
    )
      throw new Error('invalid input');
    budget.chars += locale.length;
    if (budget.chars > I18NEXT_DANGLING_NESTING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    completeLocales.add(locale);
  }
  return { keys, completeLocales };
}

export function analyzeI18nextDanglingNesting(
  input: I18nextDanglingNestingInput,
): I18nextDanglingNestingResult {
  if (!plain(input)) throw new Error('invalid input');
  dense(input.references);
  if (input.references.length > I18NEXT_DANGLING_NESTING_LIMITS.maxEdges)
    throw new Error('resource limit');
  const budget = { chars: 0 };
  const base = snapshot(input.base, budget);
  const head = snapshot(input.head, budget);
  const uncertainty = new Set<I18nextDanglingNestingResult['uncertainty'][number]>();
  const findings = new Map<string, I18nextDanglingFinding>();

  for (const raw of input.references) {
    if (!plain(raw)) throw new Error('invalid input');
    const from = readIdentity(raw.from, budget);
    if (raw.kind === 'dynamic') {
      if (Object.hasOwn(raw, 'candidates')) throw new Error('invalid input');
      if (base.keys.has(from.id) && head.keys.has(from.id)) uncertainty.add('dynamic-reference');
      continue;
    }
    if (raw.kind !== 'static') throw new Error('invalid input');
    dense(raw.candidates);
    if (
      !raw.candidates.length ||
      raw.candidates.length > I18NEXT_DANGLING_NESTING_LIMITS.maxCandidatesPerEdge
    )
      throw new Error(
        raw.candidates.length > I18NEXT_DANGLING_NESTING_LIMITS.maxCandidatesPerEdge
          ? 'resource limit'
          : 'invalid input',
      );
    const candidates = raw.candidates.map((candidate) => readIdentity(candidate, budget));
    if (new Set(candidates.map(({ id }) => id)).size !== candidates.length)
      throw new Error('invalid input');
    if (!base.keys.has(from.id)) continue;
    if (!head.keys.has(from.id)) {
      if (!head.completeLocales.has(from.key.locale)) uncertainty.add('incomplete-inventory');
      continue;
    }
    const primary = candidates[0]!;
    if (!base.keys.has(primary.id) && !base.completeLocales.has(primary.key.locale)) {
      uncertainty.add('incomplete-inventory');
      continue;
    }
    // A target absent from a complete base inventory was already missing.
    if (!base.keys.has(primary.id)) continue;
    if (candidates.some(({ id }) => head.keys.has(id))) continue;
    if (candidates.some(({ key }) => !head.completeLocales.has(key.locale))) {
      uncertainty.add('incomplete-inventory');
      continue;
    }
    const finding: I18nextDanglingFinding = {
      from: from.key,
      target: primary.key,
      candidates: candidates.map(({ key }) => key),
    };
    findings.set(JSON.stringify([from.id, primary.id]), finding);
  }

  const dangling = [...findings.values()].sort(
    (a, b) =>
      cmp(
        JSON.stringify([a.from.locale, a.from.namespace, a.from.keyPath]),
        JSON.stringify([b.from.locale, b.from.namespace, b.from.keyPath]),
      ) ||
      cmp(
        JSON.stringify([a.target.locale, a.target.namespace, a.target.keyPath]),
        JSON.stringify([b.target.locale, b.target.namespace, b.target.keyPath]),
      ),
  );
  const reasons = [...uncertainty].sort(cmp);
  return {
    validatorVersion: I18NEXT_DANGLING_NESTING_VERSION,
    evidenceLevel: 'static_tool',
    status: reasons.length ? 'uncertain' : 'checked',
    uncertainty: reasons,
    dangling,
  };
}
