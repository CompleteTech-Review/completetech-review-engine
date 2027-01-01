/** Bounded offline detection of newly impossible finite dictionary key capacities. */
export const MODEL_OUTPUT_FINITE_KEY_CAPACITY_VERSION = '1.0.0';

export type ModelOutputFiniteKeyCapacityDiagnostic =
  | {
      readonly code: 'impossible-key-capacity';
      readonly path: readonly string[];
      readonly requiredCount: number;
      readonly possibleCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputFiniteKeyCapacityResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_FINITE_KEY_CAPACITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputFiniteKeyCapacityDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly finiteNames?: ReadonlySet<string>;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type Node = ObjectNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const LEAF_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const OBJECT_KEYS = [
  'type',
  'properties',
  'required',
  'propertyNames',
  'minProperties',
  'maxProperties',
  'additionalProperties',
] as const;
const PROPERTY_NAMES_KEYS = ['enum', 'minLength', 'maxLength'] as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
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

function bounded(value: unknown): void {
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
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node))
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function readFiniteNames(value: unknown): ReadonlySet<string> | null {
  if (!isRecord(value) || !onlyKeys(value, PROPERTY_NAMES_KEYS) || !Array.isArray(value.enum))
    return null;
  const minLength = value.minLength === undefined ? 0 : value.minLength;
  const maxLength = value.maxLength;
  if (
    !validLimit(minLength) ||
    (maxLength !== undefined && !validLimit(maxLength)) ||
    (maxLength !== undefined && minLength > maxLength)
  )
    return null;
  const names = new Set<string>();
  for (const item of value.enum) {
    if (typeof item !== 'string') return null;
    const length = [...item].length;
    if (length >= minLength && (maxLength === undefined || length <= maxLength)) names.add(item);
  }
  return names;
}

function extract(value: unknown, depth: number): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type !== 'object')
    return onlyKeys(value, ['type']) && typeof value.type === 'string' && LEAF_TYPES.has(value.type)
      ? { kind: 'leaf' }
      : null;
  if (!onlyKeys(value, OBJECT_KEYS) || !isRecord(value.properties)) return null;
  if (
    (value.minProperties !== undefined && !validLimit(value.minProperties)) ||
    (value.maxProperties !== undefined && !validLimit(value.maxProperties)) ||
    (value.minProperties !== undefined &&
      value.maxProperties !== undefined &&
      (value.minProperties as number) > (value.maxProperties as number)) ||
    (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
  )
    return null;

  const props = new Map<string, Node>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const child = extract(value.properties[name], depth + 1);
    if (!child) return null;
    props.set(name, child);
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || !props.has(name) || seen.has(name)) return null;
      seen.add(name);
    }
  }

  let finiteNames: ReadonlySet<string> | undefined;
  if (value.propertyNames !== undefined) {
    const parsed = readFiniteNames(value.propertyNames);
    if (!parsed) return null;
    finiteNames = parsed;
    if (value.additionalProperties === false)
      finiteNames = new Set([...parsed].filter((name) => props.has(name)));
  }
  return {
    kind: 'object',
    properties: props,
    ...(value.minProperties === undefined ? {} : { minProperties: value.minProperties as number }),
    ...(value.maxProperties === undefined ? {} : { maxProperties: value.maxProperties as number }),
    ...(finiteNames === undefined ? {} : { finiteNames }),
  };
}

function inconclusive(): ModelOutputFiniteKeyCapacityResult {
  return {
    validatorVersion: MODEL_OUTPUT_FINITE_KEY_CAPACITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares finite property name capacities on retained objects in decoded schemas. */
export function compareModelOutputFiniteKeyCapacity(
  before: unknown,
  after: unknown,
): ModelOutputFiniteKeyCapacityResult {
  bounded(before);
  bounded(after);
  const oldRoot = extract(before, 0);
  const newRoot = extract(after, 0);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelOutputFiniteKeyCapacityDiagnostic[] = [];
  let incompatible = false;
  function compare(oldNode: ObjectNode, newNode: ObjectNode, path: readonly string[]): void {
    if (
      newNode.minProperties !== undefined &&
      newNode.finiteNames !== undefined &&
      newNode.minProperties > newNode.finiteNames.size &&
      (oldNode.finiteNames === undefined ||
        oldNode.minProperties === undefined ||
        oldNode.minProperties <= oldNode.finiteNames.size)
    ) {
      diagnostics.push({
        code: 'impossible-key-capacity',
        path,
        requiredCount: newNode.minProperties,
        possibleCount: newNode.finiteNames.size,
        evidenceLevel: 'model_inferred',
      });
    }
    for (const [name, oldChild] of oldNode.properties) {
      const newChild = newNode.properties.get(name);
      if (!newChild) continue;
      if (oldChild.kind === 'object' && newChild.kind === 'object')
        compare(oldChild, newChild, [...path, name]);
      else if (oldChild.kind !== newChild.kind) incompatible = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return b.code === 'inconclusive' ? 0 : -1;
    if (b.code === 'inconclusive') return 1;
    if (a.path.length !== b.path.length) {
      for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
        const order = compareStrings(a.path[i]!, b.path[i]!);
        if (order) return order;
      }
      return a.path.length - b.path.length;
    }
    for (let i = 0; i < a.path.length; i++) {
      const order = compareStrings(a.path[i]!, b.path[i]!);
      if (order) return order;
    }
    return 0;
  });
  return {
    validatorVersion: MODEL_OUTPUT_FINITE_KEY_CAPACITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
