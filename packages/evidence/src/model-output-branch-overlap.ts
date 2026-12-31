/** Bounded offline detection of ambiguous ModelGuard oneOf object branches. */
export const MODEL_OUTPUT_BRANCH_OVERLAP_VERSION = '1.0.0';

export type ModelOutputBranchOverlapDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'overlapping-branches';
      readonly firstBranch: number;
      readonly secondBranch: number;
      readonly kind: 'partial-overlap' | 'duplicate';
      readonly witnessProperties: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputBranchOverlapResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_BRANCH_OVERLAP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputBranchOverlapDiagnostic[];
}

interface Domain {
  readonly values: ReadonlySet<string>;
  readonly signature: readonly string[];
}
interface Branch {
  readonly properties: ReadonlyMap<string, Domain>;
  readonly required: ReadonlySet<string>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
function valueMatchesType(value: unknown, type: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}
function encodeValue(value: unknown): string {
  return JSON.stringify(value);
}
function parseBranch(value: unknown): Branch | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'properties', 'required', 'additionalProperties']) ||
    value.type !== 'object' ||
    value.additionalProperties !== false ||
    !record(value.properties) ||
    !Array.isArray(value.required)
  )
    return null;
  const properties = new Map<string, Domain>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const candidate = value.properties[name];
    if (
      !record(candidate) ||
      !onlyKeys(candidate, ['type', 'enum']) ||
      !Array.isArray(candidate.enum) ||
      !['string', 'number', 'integer', 'boolean', 'null'].includes(String(candidate.type))
    )
      return null;
    const values = new Set<string>();
    for (const item of candidate.enum) {
      if (!valueMatchesType(item, candidate.type)) return null;
      const encoded = encodeValue(item);
      if (values.has(encoded)) return null;
      values.add(encoded);
    }
    const signature = [...values].sort(compareStrings);
    properties.set(name, { values, signature });
  }
  const required = new Set<string>();
  for (const name of value.required) {
    if (typeof name !== 'string' || !NAME.test(name) || !properties.has(name) || required.has(name))
      return null;
    required.add(name);
  }
  return { properties, required };
}
function inconclusive(): ModelOutputBranchOverlapResult {
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_OVERLAP_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function duplicate(a: Branch, b: Branch): boolean {
  if (
    a.required.size !== b.required.size ||
    [...a.required].some((name) => !b.required.has(name)) ||
    a.properties.size !== b.properties.size
  )
    return false;
  for (const [name, domain] of a.properties) {
    const other = b.properties.get(name);
    if (!other || domain.signature.length !== other.signature.length) return false;
    if (domain.signature.some((value, index) => value !== other.signature[index])) return false;
  }
  return true;
}

/** Finds pairs of closed object alternatives that accept at least one common object. */
export function inspectModelOutputBranchOverlaps(value: unknown): ModelOutputBranchOverlapResult {
  if (
    !withinLimits(value) ||
    !record(value) ||
    !onlyKeys(value, ['oneOf']) ||
    !Array.isArray(value.oneOf) ||
    value.oneOf.length < 2
  )
    return inconclusive();
  const branches: Branch[] = [];
  for (const candidate of value.oneOf) {
    const branch = parseBranch(candidate);
    if (!branch) return inconclusive();
    branches.push(branch);
  }

  const diagnostics: ModelOutputBranchOverlapDiagnostic[] = [];
  for (let first = 0; first < branches.length; first++) {
    const a = branches[first]!;
    for (let second = first + 1; second < branches.length; second++) {
      const b = branches[second]!;
      const requiredNames = [...new Set([...a.required, ...b.required])].sort(compareStrings);
      let compatible = true;
      for (const name of requiredNames) {
        const left = a.properties.get(name)?.values;
        const right = b.properties.get(name)?.values;
        if (!left || !right || ![...left].some((item) => right.has(item))) {
          compatible = false;
          break;
        }
      }
      if (compatible) {
        diagnostics.push({
          code: 'overlapping-branches',
          firstBranch: first,
          secondBranch: second,
          kind: duplicate(a, b) ? 'duplicate' : 'partial-overlap',
          witnessProperties: requiredNames,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_OVERLAP_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
