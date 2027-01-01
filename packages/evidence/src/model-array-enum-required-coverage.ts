/** Bounded offline detection of impossible required contains coverage on enum arrays. */
export const MODEL_ARRAY_ENUM_REQUIRED_COVERAGE_VERSION = '1.0.0';

export type ModelArrayEnumRequiredCoverageDiagnostic =
  | {
      readonly code: 'newly-impossible-required-coverage';
      readonly property: string;
      /** Null when at least one required clause has no item enum witness. */
      readonly minimumDistinctItems: number | null;
      readonly maxItems: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayEnumRequiredCoverageResult {
  readonly validatorVersion: typeof MODEL_ARRAY_ENUM_REQUIRED_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayEnumRequiredCoverageDiagnostic[];
}

type Scalar = string | number | boolean | null;
interface Domain {
  readonly maxItems: number;
  readonly candidates: readonly Scalar[];
  readonly clauses: readonly ReadonlySet<string>[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_CANDIDATES = 32;
const MAX_CLAUSES = 12;
const MAX_SEARCH_STEPS = 50_000;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    )
      return;
    if ((!record(node) && !Array.isArray(node)) || active.has(node))
      throw new Error('invalid or oversized input');
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH)
        throw new Error('invalid or oversized input');
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      )
        throw new Error('invalid or oversized input');
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function key(value: Scalar): string {
  const kind = value === null ? 'null' : typeof value === 'number' ? 'number' : typeof value;
  return `${kind}:${JSON.stringify(value === 0 ? 0 : value)}`;
}

function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function parseDomain(value: unknown): Domain | null {
  if (
    !record(value) ||
    !only(value, ['type', 'items', 'maxItems', 'contains']) ||
    value.type !== 'array' ||
    !Number.isSafeInteger(value.maxItems) ||
    (value.maxItems as number) < 0 ||
    !record(value.items) ||
    !only(value.items, ['type', 'enum']) ||
    !Array.isArray(value.items.enum)
  )
    return null;
  const itemTypes = typeof value.items.type === 'string' ? [value.items.type] : value.items.type;
  const validTypes = ['string', 'number', 'integer', 'boolean', 'null'];
  if (
    !Array.isArray(itemTypes) ||
    itemTypes.length === 0 ||
    itemTypes.some((type) => typeof type !== 'string' || !validTypes.includes(type)) ||
    new Set(itemTypes).size !== itemTypes.length
  )
    return null;
  if (value.items.enum.length > MAX_CANDIDATES) return null;
  const candidates: Scalar[] = [];
  const seen = new Set<string>();
  for (const entry of value.items.enum) {
    if (!scalar(entry) || seen.has(key(entry))) return null;
    seen.add(key(entry));
    const type = entry === null ? 'null' : typeof entry === 'number' ? 'number' : typeof entry;
    if (
      itemTypes.includes(type) ||
      (type === 'number' && Number.isInteger(entry) && itemTypes.includes('integer'))
    )
      candidates.push(entry);
  }
  if (
    !Array.isArray(value.contains) ||
    value.contains.length === 0 ||
    value.contains.length > MAX_CLAUSES
  )
    return null;
  const clauses: ReadonlySet<string>[] = [];
  for (const raw of value.contains) {
    if (
      !record(raw) ||
      !only(raw, ['enum', 'minContains']) ||
      (raw.minContains !== undefined && raw.minContains !== 1) ||
      !Array.isArray(raw.enum) ||
      raw.enum.length === 0
    )
      return null;
    const values = new Set<string>();
    for (const entry of raw.enum) {
      if (!scalar(entry) || values.has(key(entry))) return null;
      values.add(key(entry));
    }
    clauses.push(values);
  }
  return { maxItems: value.maxItems as number, candidates, clauses };
}

function minimumWitnesses(domain: Domain): number | null {
  const masks = domain.candidates
    .map((candidate) => {
      const candidateKey = key(candidate);
      let mask = 0n;
      domain.clauses.forEach((clause, index) => {
        if (clause.has(candidateKey)) mask |= 1n << BigInt(index);
      });
      return mask;
    })
    .filter((mask) => mask !== 0n);
  const full = (1n << BigInt(domain.clauses.length)) - 1n;
  if (
    domain.clauses.some((_, index) => !masks.some((mask) => (mask & (1n << BigInt(index))) !== 0n))
  )
    return Number.POSITIVE_INFINITY;
  let steps = 0;
  for (let limit = 1; limit <= Math.min(domain.clauses.length, masks.length); limit++) {
    const found = (covered: bigint, start: number, remaining: number): boolean => {
      if (++steps > MAX_SEARCH_STEPS) throw new Error('search limit');
      if (covered === full) return true;
      if (remaining === 0) return false;
      for (let i = start; i < masks.length; i++)
        if (found(covered | masks[i]!, i + 1, remaining - 1)) return true;
      return false;
    };
    if (found(0n, 0, limit)) return limit;
  }
  return Number.POSITIVE_INFINITY;
}

function extract(value: unknown): ReadonlyMap<string, Domain> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const result = new Map<string, Domain>();
  for (const name of Object.keys(value.properties).sort(compare)) {
    if (!NAME.test(name)) return null;
    const domain = parseDomain(value.properties[name]);
    if (!domain) return null;
    result.set(name, domain);
  }
  return result;
}

function inconclusive(): ModelArrayEnumRequiredCoverageResult {
  return {
    validatorVersion: MODEL_ARRAY_ENUM_REQUIRED_COVERAGE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Detects newly impossible finite enum arrays whose contains clauses need more witnesses than maxItems. */
export function compareModelArrayEnumRequiredCoverage(
  before: unknown,
  after: unknown,
): ModelArrayEnumRequiredCoverageResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();
  const diagnostics: ModelArrayEnumRequiredCoverageDiagnostic[] = [];
  try {
    for (const [property, next] of newProperties) {
      const previous = oldProperties.get(property);
      if (!previous) continue;
      const minimum = minimumWitnesses(next);
      const wasMinimum = minimumWitnesses(previous);
      if (
        minimum !== null &&
        minimum > next.maxItems &&
        (wasMinimum === null || wasMinimum <= previous.maxItems)
      ) {
        diagnostics.push({
          code: 'newly-impossible-required-coverage',
          property,
          minimumDistinctItems: Number.isFinite(minimum) ? minimum : null,
          maxItems: next.maxItems,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  } catch {
    return inconclusive();
  }
  return {
    validatorVersion: MODEL_ARRAY_ENUM_REQUIRED_COVERAGE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
