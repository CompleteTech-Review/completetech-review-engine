/** Bounded offline comparison for impossible integer lattices in ModelGuard output schemas. */
export const MODEL_OUTPUT_INTEGER_LATTICE_VERSION = '1.0.0';

export type ModelOutputIntegerLatticeDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code:
        'newly-impossible-required-property' | 'optional-property-invalid-when-present';
      readonly path: readonly string[];
      readonly witness: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'already-impossible-property';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'newly-required-already-impossible-property';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputIntegerLatticeResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_INTEGER_LATTICE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputIntegerLatticeDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
}
interface IntegerNode {
  readonly kind: 'integer';
  readonly minimum?: bigint;
  readonly maximum?: bigint;
  readonly multipleOf: bigint;
}
interface OtherNode {
  readonly kind: 'other';
}
type SchemaNode = ObjectNode | IntegerNode | OtherNode;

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
function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}
function parseInteger(value: unknown): IntegerNode | null {
  if (
    !record(value) ||
    !onlyKeys(value, [
      'type',
      'minimum',
      'maximum',
      'exclusiveMinimum',
      'exclusiveMaximum',
      'multipleOf',
    ]) ||
    value.type !== 'integer'
  )
    return null;
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = value;
  if (
    (minimum !== undefined && !safeInteger(minimum)) ||
    (maximum !== undefined && !safeInteger(maximum)) ||
    (exclusiveMinimum !== undefined &&
      (typeof exclusiveMinimum !== 'number' ||
        !Number.isFinite(exclusiveMinimum) ||
        Math.abs(exclusiveMinimum) > Number.MAX_SAFE_INTEGER)) ||
    (exclusiveMaximum !== undefined &&
      (typeof exclusiveMaximum !== 'number' ||
        !Number.isFinite(exclusiveMaximum) ||
        Math.abs(exclusiveMaximum) > Number.MAX_SAFE_INTEGER)) ||
    (multipleOf !== undefined && (!safeInteger(multipleOf) || multipleOf < 1))
  )
    return null;
  let low = minimum === undefined ? undefined : BigInt(minimum);
  let high = maximum === undefined ? undefined : BigInt(maximum);
  if (exclusiveMinimum !== undefined) {
    const openLow = BigInt(Math.floor(exclusiveMinimum) + 1);
    if (low === undefined || openLow > low) low = openLow;
  }
  if (exclusiveMaximum !== undefined) {
    const openHigh = BigInt(Math.ceil(exclusiveMaximum) - 1);
    if (high === undefined || openHigh < high) high = openHigh;
  }
  return {
    kind: 'integer',
    ...(low === undefined ? {} : { minimum: low }),
    ...(high === undefined ? {} : { maximum: high }),
    multipleOf: BigInt(multipleOf ?? 1),
  };
}
function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !record(value)) return null;
  if (value.type === 'object') {
    if (!onlyKeys(value, ['type', 'properties', 'required']) || !record(value.properties))
      return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!NAME.test(name)) return null;
      const child = extract(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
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
    return { kind: 'object', properties, required };
  }
  if (value.type === 'integer') return parseInteger(value);
  if (
    onlyKeys(value, ['type']) &&
    ['number', 'string', 'boolean', 'null'].includes(String(value.type))
  )
    return { kind: 'other' };
  return null;
}
function feasible(node: IntegerNode): boolean {
  const first =
    node.minimum === undefined
      ? undefined
      : ceilDiv(node.minimum, node.multipleOf) * node.multipleOf;
  const last =
    node.maximum === undefined
      ? undefined
      : floorDiv(node.maximum, node.multipleOf) * node.multipleOf;
  return first === undefined || last === undefined || first <= last;
}
function floorDiv(value: bigint, divisor: bigint): bigint {
  const q = value / divisor;
  return value < 0n && value % divisor !== 0n ? q - 1n : q;
}
function ceilDiv(value: bigint, divisor: bigint): bigint {
  return -floorDiv(-value, divisor);
}
function witness(node: IntegerNode): number | null {
  let value = 0n;
  if (node.minimum !== undefined && value < node.minimum)
    value = ceilDiv(node.minimum, node.multipleOf) * node.multipleOf;
  if (node.maximum !== undefined && value > node.maximum)
    value = floorDiv(node.maximum, node.multipleOf) * node.multipleOf;
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER))
    return null;
  return Number(value);
}
function inconclusive(): ModelOutputIntegerLatticeResult {
  return {
    validatorVersion: MODEL_OUTPUT_INTEGER_LATTICE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Finds retained integer properties that became impossible in decoded inline output schemas. */
export function compareModelOutputIntegerLattice(
  before: unknown,
  after: unknown,
): ModelOutputIntegerLatticeResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelOutputIntegerLatticeDiagnostic[] = [];
  let incompatible = false;
  let unrepresentableWitness = false;
  function compare(
    oldObject: ObjectNode,
    newObject: ObjectNode,
    path: readonly string[],
    oldRequired: boolean,
    newRequired: boolean,
  ): void {
    for (const [name, oldField] of oldObject.properties) {
      const next = newObject.properties.get(name);
      if (!next) continue;
      const fieldPath = [...path, name];
      const wasRequired = oldRequired && oldObject.required.has(name);
      const isRequired = newRequired && newObject.required.has(name);
      if (oldField.kind === 'object' && next.kind === 'object')
        compare(oldField, next, fieldPath, wasRequired, isRequired);
      else if (oldField.kind === 'integer' && next.kind === 'integer') {
        if (!feasible(next)) {
          if (!feasible(oldField)) {
            diagnostics.push({
              code:
                !wasRequired && isRequired
                  ? 'newly-required-already-impossible-property'
                  : 'already-impossible-property',
              path: fieldPath,
              evidenceLevel: 'model_inferred',
            });
          } else {
            const priorWitness = witness(oldField);
            if (priorWitness === null) {
              unrepresentableWitness = true;
              continue;
            }
            diagnostics.push({
              code: isRequired
                ? 'newly-impossible-required-property'
                : 'optional-property-invalid-when-present',
              path: fieldPath,
              witness: priorWitness,
              evidenceLevel: 'model_inferred',
            });
          }
        }
      } else if (oldField.kind === 'object' || next.kind === 'object') incompatible = true;
    }
  }
  compare(oldRoot, newRoot, [], true, true);
  if (incompatible || unrepresentableWitness) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
      const delta = compareStrings(a.path[i]!, b.path[i]!);
      if (delta) return delta;
    }
    return a.path.length - b.path.length;
  });
  return {
    validatorVersion: MODEL_OUTPUT_INTEGER_LATTICE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
