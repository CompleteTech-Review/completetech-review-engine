/** Bounded offline comparison of explicit ModelGuard oneOf and anyOf object branches. */
export const MODEL_OUTPUT_EXCLUSIVE_BRANCHES_VERSION = '1.0.0';

export type ModelOutputExclusiveBranchesDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'exclusivity-changed';
      readonly direction: 'expanded' | 'contracted';
      readonly branches: readonly [number, number];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputExclusiveBranchesResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_EXCLUSIVE_BRANCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputExclusiveBranchesDiagnostic[];
}

type Primitive = 'string' | 'number' | 'integer' | 'boolean' | 'null';
interface Branch {
  readonly signature: string;
  readonly properties: ReadonlyMap<string, Primitive>;
  readonly required: ReadonlySet<string>;
}
interface Union {
  readonly kind: 'oneOf' | 'anyOf';
  readonly branches: readonly Branch[];
}

const TYPES: readonly Primitive[] = ['string', 'number', 'integer', 'boolean', 'null'];
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_DIAGNOSTICS = 256;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}
function keysOnly(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function bounded(value: unknown): boolean {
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
    const own = Reflect.ownKeys(node);
    if (
      own.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || own.length !== node.length + 1))
    )
      return false;
    for (const key of own) {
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
function primitive(value: unknown): value is Primitive {
  return typeof value === 'string' && (TYPES as readonly string[]).includes(value);
}
function parseBranch(value: unknown): Branch | null {
  if (
    !record(value) ||
    !keysOnly(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const properties = new Map<string, Primitive>();
  for (const name of Object.keys(value.properties).sort()) {
    const schema = value.properties[name];
    if (
      !NAME.test(name) ||
      !record(schema) ||
      !keysOnly(schema, ['type']) ||
      !primitive(schema.type)
    )
      return null;
    properties.set(name, schema.type);
  }
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !NAME.test(name) ||
        !properties.has(name) ||
        required.has(name)
      )
        return null;
      required.add(name);
    }
  }
  const signature = JSON.stringify([
    [...properties].map(([name, type]) => [name, type]),
    [...required].sort(),
  ]);
  return { signature, properties, required };
}
function parseUnion(value: unknown): Union | null {
  if (!record(value) || Object.keys(value).length !== 1) return null;
  const kind = Object.keys(value)[0];
  if (kind !== 'oneOf' && kind !== 'anyOf') return null;
  const alternatives = value[kind];
  if (!Array.isArray(alternatives) || alternatives.length < 1) return null;
  const branches: Branch[] = [];
  for (const alternative of alternatives) {
    const branch = parseBranch(alternative);
    if (!branch) return null;
    branches.push(branch);
  }
  return { kind, branches };
}
function compatible(a: Branch, b: Branch): boolean {
  const needed = new Set([...a.required, ...b.required]);
  for (const name of needed) {
    const left = a.properties.get(name);
    const right = b.properties.get(name);
    if (
      left !== undefined &&
      right !== undefined &&
      left !== right &&
      !(left === 'integer' && right === 'number') &&
      !(left === 'number' && right === 'integer')
    )
      return false;
  }
  return true;
}
function overlaps(union: Union): [number, number][] {
  const pairs: [number, number][] = [];
  for (let left = 0; left < union.branches.length; left++) {
    for (let right = left + 1; right < union.branches.length; right++) {
      if (compatible(union.branches[left]!, union.branches[right]!)) pairs.push([left, right]);
    }
  }
  return pairs;
}
function inconclusive(): ModelOutputExclusiveBranchesResult {
  return {
    validatorVersion: MODEL_OUTPUT_EXCLUSIVE_BRANCHES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Reports newly admitted shared objects on oneOf→anyOf and newly rejected ones in reverse. */
export function compareModelOutputExclusiveBranches(
  before: unknown,
  after: unknown,
): ModelOutputExclusiveBranchesResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldUnion = parseUnion(before);
  const newUnion = parseUnion(after);
  if (!oldUnion || !newUnion) return inconclusive();
  if (oldUnion.kind === newUnion.kind) {
    return {
      validatorVersion: MODEL_OUTPUT_EXCLUSIVE_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    };
  }

  const direction: 'expanded' | 'contracted' =
    oldUnion.kind === 'oneOf' ? 'expanded' : 'contracted';
  const target = direction === 'expanded' ? newUnion : oldUnion;
  const pairs = overlaps(target);
  if (pairs.length > MAX_DIAGNOSTICS) return inconclusive();
  const diagnostics = pairs.map(([left, right]) => ({
    code: 'exclusivity-changed' as const,
    direction,
    branches: [left, right] as const,
    evidenceLevel: 'model_inferred' as const,
  }));
  return {
    validatorVersion: MODEL_OUTPUT_EXCLUSIVE_BRANCHES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
