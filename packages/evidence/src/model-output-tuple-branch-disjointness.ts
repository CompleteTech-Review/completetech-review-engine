/** Bounded offline detection of tuple alternatives that become ambiguous. */
export const MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION = '1.0.0';

export type ModelOutputTupleBranchDisjointnessDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-overlapping-tuple-branches';
      readonly firstBranch: number;
      readonly secondBranch: number;
      readonly positions: readonly number[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputTupleBranchDisjointnessResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputTupleBranchDisjointnessDiagnostic[];
}

type Primitive = string | number | boolean | null;
interface Tuple {
  readonly positions: readonly ReadonlySet<string>[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_TUPLE_LENGTH = 64;
const MAX_ENUM = 64;
const MAX_STRING_LENGTH = 512;
const TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof TYPES)[number];

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function primitiveType(value: Primitive): PrimitiveType {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  return Number.isInteger(value) ? 'integer' : 'number';
}

function matchesType(value: Primitive, type: PrimitiveType): boolean {
  const actual = primitiveType(value);
  return actual === type || (actual === 'integer' && type === 'number');
}

function identity(value: Primitive): string {
  return JSON.stringify(value === 0 ? 0 : value);
}

function parsePosition(value: unknown): ReadonlySet<string> | null {
  if (!record(value) || !onlyKeys(value, ['type', 'const', 'enum'])) return null;
  const hasConst = Object.hasOwn(value, 'const');
  const hasEnum = Object.hasOwn(value, 'enum');
  if (hasConst === hasEnum) return null;
  let rawValues: unknown[];
  if (hasConst) rawValues = [value.const];
  else {
    if (!Array.isArray(value.enum) || value.enum.length === 0 || value.enum.length > MAX_ENUM)
      return null;
    rawValues = value.enum;
  }
  let declaredTypes: Set<PrimitiveType> | null = null;
  if (value.type !== undefined) {
    const rawTypes = Array.isArray(value.type) ? value.type : [value.type];
    if (
      rawTypes.length === 0 ||
      rawTypes.some((type) => typeof type !== 'string' || !TYPES.includes(type as PrimitiveType))
    )
      return null;
    declaredTypes = new Set(rawTypes as PrimitiveType[]);
    if (declaredTypes.size !== rawTypes.length) return null;
  }
  const values = new Set<string>();
  for (const raw of rawValues) {
    if (
      raw !== null &&
      typeof raw !== 'string' &&
      typeof raw !== 'boolean' &&
      (typeof raw !== 'number' || !Number.isFinite(raw))
    )
      return null;
    const primitive = raw as Primitive;
    if (declaredTypes && ![...declaredTypes].some((type) => matchesType(primitive, type)))
      return null;
    const encoded = identity(primitive);
    if (values.has(encoded)) return null;
    values.add(encoded);
  }
  return values;
}

function parseTuple(value: unknown): Tuple | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'prefixItems', 'items']) ||
    value.type !== 'array' ||
    !Array.isArray(value.prefixItems) ||
    value.prefixItems.length === 0 ||
    value.prefixItems.length > MAX_TUPLE_LENGTH ||
    value.items !== false
  )
    return null;
  const positions: ReadonlySet<string>[] = [];
  for (const position of value.prefixItems) {
    const domain = parsePosition(position);
    if (!domain) return null;
    positions.push(domain);
  }
  return { positions };
}

function parseRoot(value: unknown): readonly Tuple[] | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['oneOf']) ||
    !Array.isArray(value.oneOf) ||
    value.oneOf.length < 2
  )
    return null;
  const tuples: Tuple[] = [];
  for (const candidate of value.oneOf) {
    const tuple = parseTuple(candidate);
    if (!tuple) return null;
    tuples.push(tuple);
  }
  return tuples;
}

function overlaps(a: Tuple, b: Tuple): boolean {
  return (
    a.positions.length === b.positions.length &&
    a.positions.every((domain, index) => [...domain].some((item) => b.positions[index]!.has(item)))
  );
}

function inconclusive(): ModelOutputTupleBranchDisjointnessResult {
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Finds branch pairs that were disjoint before and accept a common fixed tuple after. */
export function compareModelOutputTupleBranchDisjointness(
  before: unknown,
  after: unknown,
): ModelOutputTupleBranchDisjointnessResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldBranches = parseRoot(before);
  const newBranches = parseRoot(after);
  if (!oldBranches || !newBranches) return inconclusive();
  const diagnostics: ModelOutputTupleBranchDisjointnessDiagnostic[] = [];
  for (let first = 0; first < newBranches.length; first++) {
    for (let second = first + 1; second < newBranches.length; second++) {
      const oldFirst = oldBranches[first];
      const oldSecond = oldBranches[second];
      const nextFirst = newBranches[first]!;
      const nextSecond = newBranches[second]!;
      if (
        oldFirst &&
        oldSecond &&
        !overlaps(oldFirst, oldSecond) &&
        overlaps(nextFirst, nextSecond)
      ) {
        diagnostics.push({
          code: 'newly-overlapping-tuple-branches',
          firstBranch: first,
          secondBranch: second,
          positions: nextFirst.positions.map((_, index) => index),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
