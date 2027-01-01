/** Bounded offline detection of newly impossible disjoint `contains` array requirements. */
export const MODEL_OUTPUT_DISJOINT_CONTAINS_VERSION = '1.0.0';

const DIALECTS = new Set([
  'https://json-schema.org/draft/2020-12/schema',
  'https://json-schema.org/draft/2019-09/schema',
]);
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type ModelOutputDisjointContainsDiagnostic =
  | {
      readonly code: 'newly-impossible-disjoint-contains';
      readonly path: readonly string[];
      readonly requiredCapacity: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputDisjointContainsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_DISJOINT_CONTAINS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputDisjointContainsDiagnostic[];
}

interface ArrayConstraint {
  readonly maxItems?: number;
  readonly requiredCapacity: number;
  readonly impossible: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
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
        !descriptor ||
        !descriptor.enumerable ||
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

function limit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function parseBranch(
  value: unknown,
): { readonly domain: ReadonlySet<string>; readonly minimum: number } | null {
  if (!record(value) || !onlyKeys(value, ['contains', 'minContains'])) return null;
  if (value.minContains !== undefined && !limit(value.minContains)) return null;
  if (
    !record(value.contains) ||
    !onlyKeys(value.contains, ['type', 'enum']) ||
    value.contains.type !== 'string' ||
    !Array.isArray(value.contains.enum) ||
    value.contains.enum.length === 0
  )
    return null;
  const domain = new Set<string>();
  for (const item of value.contains.enum) {
    if (typeof item !== 'string') return null;
    domain.add(item);
  }
  return { domain, minimum: (value.minContains as number | undefined) ?? 1 };
}

function parseArray(value: unknown): ArrayConstraint | null {
  if (!record(value) || !onlyKeys(value, ['type', 'maxItems', 'allOf']) || value.type !== 'array')
    return null;
  if (value.maxItems !== undefined && !limit(value.maxItems)) return null;
  if (value.allOf === undefined) return { requiredCapacity: 0, impossible: false };
  if (!Array.isArray(value.allOf) || value.allOf.length !== 2 || value.maxItems === undefined)
    return null;
  const branches = value.allOf.map(parseBranch);
  if (!branches[0] || !branches[1]) return null;
  for (const member of branches[0].domain) {
    if (branches[1].domain.has(member))
      return { maxItems: value.maxItems as number, requiredCapacity: 0, impossible: false };
  }
  const requiredCapacity = branches[0].minimum + branches[1].minimum;
  if (!Number.isSafeInteger(requiredCapacity)) return null;
  return {
    maxItems: value.maxItems as number,
    requiredCapacity,
    impossible: requiredCapacity > (value.maxItems as number),
  };
}

function extract(value: unknown): ReadonlyMap<string, ArrayConstraint> | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['$schema', 'type', 'properties']) ||
    typeof value.$schema !== 'string' ||
    !DIALECTS.has(value.$schema) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const properties = new Map<string, ArrayConstraint>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const array = parseArray(value.properties[name]);
    if (!array) return null;
    properties.set(name, array);
  }
  return properties;
}

function inconclusive(): ModelOutputDisjointContainsResult {
  return {
    validatorVersion: MODEL_OUTPUT_DISJOINT_CONTAINS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares bounded decoded schemas and reports newly impossible disjoint contains requirements. */
export function compareModelOutputDisjointContains(
  before: unknown,
  after: unknown,
): ModelOutputDisjointContainsResult {
  bound(before);
  bound(after);
  const previous = extract(before);
  const next = extract(after);
  if (!previous || !next) return inconclusive();
  const diagnostics: ModelOutputDisjointContainsDiagnostic[] = [];
  for (const [name, candidate] of next) {
    if (!candidate.impossible || previous.get(name)?.impossible) continue;
    diagnostics.push({
      code: 'newly-impossible-disjoint-contains',
      path: [name],
      requiredCapacity: candidate.requiredCapacity,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: MODEL_OUTPUT_DISJOINT_CONTAINS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
