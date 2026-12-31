import { isProxy } from 'node:util/types';

export const MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION = '1.0.0';

interface CapacityConflict {
  readonly path: readonly string[];
  readonly minimumProperties: number;
  readonly maxProperties: number;
  readonly witness: readonly { readonly property: string; readonly requiredBy: string | null }[];
  readonly witnessTruncated: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export type ModelDependentPropertyCapacityDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | (CapacityConflict & { readonly code: 'newly-impossible-base' })
  | (CapacityConflict & { readonly code: 'newly-impossible-trigger'; readonly trigger: string });

export interface ModelDependentPropertyCapacityResult {
  readonly validatorVersion: typeof MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelDependentPropertyCapacityDiagnostic[];
}

interface ObjectNode {
  readonly properties: ReadonlyMap<string, ObjectNode | 'leaf'>;
  readonly required: readonly string[];
  readonly dependentRequired: ReadonlyMap<string, readonly string[]>;
  readonly maxProperties: number;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_WITNESS = 16;
const PROPERTY_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required', 'dependentRequired', 'maxProperties'];
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Check descriptors before reading schema fields, as in model-required-dependencies.
function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if (isProxy(node) || (!isRecord(node) && !Array.isArray(node)) || active.has(node))
      return false;
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array &&
        (Object.getPrototypeOf(node) !== Array.prototype ||
          node.length > MAX_WIDTH ||
          keys.length !== node.length + 1))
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

function declaredNames(value: unknown, properties: ObjectNode['properties']): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || !properties.has(name) || names.has(name)) return null;
    names.add(name);
  }
  return [...names].sort();
}

function extract(value: unknown): ObjectNode | 'leaf' | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (value.type !== 'object') {
    return keys.length === 1 && typeof value.type === 'string' && LEAF_TYPES.includes(value.type)
      ? 'leaf'
      : null;
  }
  if (!keys.every((key) => OBJECT_KEYS.includes(key)) || !isRecord(value.properties)) return null;
  const { maxProperties } = value;
  if (
    maxProperties !== undefined &&
    (typeof maxProperties !== 'number' || !Number.isSafeInteger(maxProperties) || maxProperties < 0)
  )
    return null;

  const properties = new Map<string, ObjectNode | 'leaf'>();
  for (const name of Object.keys(value.properties).sort()) {
    if (!PROPERTY_NAME.test(name)) return null;
    const field = extract(value.properties[name]);
    if (!field) return null;
    properties.set(name, field);
  }
  const required = value.required === undefined ? [] : declaredNames(value.required, properties);
  if (!required) return null;
  const dependentRequired = new Map<string, readonly string[]>();
  if (value.dependentRequired !== undefined) {
    if (!isRecord(value.dependentRequired)) return null;
    for (const [trigger, targets] of Object.entries(value.dependentRequired)) {
      if (!properties.has(trigger)) return null;
      const names = declaredNames(targets, properties);
      if (!names) return null;
      dependentRequired.set(trigger, names);
    }
  }
  return { properties, required, dependentRequired, maxProperties: maxProperties ?? Infinity };
}

type Closure = ReadonlyMap<string, string | null>;

// Map iteration visits appended names in breadth-first order. The first predecessor
// explains each forced property once, including through diamonds and cycles.
// The base is already closed, so no path through it can add another property.
function closure(node: ObjectNode, seeds = node.required, base?: Closure): Closure {
  const parents = new Map<string, string | null>();
  for (const name of seeds) {
    if (!base?.has(name)) parents.set(name, null);
  }
  for (const name of parents.keys()) {
    for (const target of node.dependentRequired.get(name) ?? []) {
      if (!base?.has(target) && !parents.has(target)) parents.set(target, name);
    }
  }
  return parents;
}

function conflict(
  path: readonly string[],
  maxProperties: number,
  ...groups: Closure[]
): CapacityConflict {
  const witness = [];
  let minimumProperties = 0;
  for (const parents of groups) {
    minimumProperties += parents.size;
    for (const [property, requiredBy] of parents) {
      if (witness.length === MAX_WITNESS) break;
      witness.push({ property, requiredBy });
    }
  }
  return {
    path,
    minimumProperties,
    maxProperties,
    witness,
    witnessTruncated: minimumProperties > witness.length,
    evidenceLevel: 'model_inferred',
  };
}

function compareCapacity(
  before: ObjectNode,
  after: ObjectNode,
  path: readonly string[],
  diagnostics: ModelDependentPropertyCapacityDiagnostic[],
): void {
  const { maxProperties } = after;
  if (maxProperties >= after.properties.size) return;
  const oldBase = closure(before);
  if (oldBase.size > before.maxProperties) return;
  const base = closure(after);
  if (base.size > maxProperties) {
    diagnostics.push({ code: 'newly-impossible-base', ...conflict(path, maxProperties, base) });
    return;
  }
  for (const trigger of after.properties.keys()) {
    if (base.has(trigger) || !before.properties.has(trigger)) continue;
    const extra = closure(after, [trigger], base);
    if (base.size + extra.size <= maxProperties) continue;
    if (
      before.maxProperties < before.properties.size &&
      oldBase.size + closure(before, [trigger], oldBase).size > before.maxProperties
    )
      continue;
    // Show the conditional chain first, even if the base alone would fill the witness.
    diagnostics.push({
      code: 'newly-impossible-trigger',
      trigger,
      ...conflict(path, maxProperties, extra, base),
    });
  }
}

function inconclusive(): ModelDependentPropertyCapacityResult {
  return {
    validatorVersion: MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Offline local capacity comparison on retained inline object paths. */
export function compareModelDependentPropertyCapacity(
  before: unknown,
  after: unknown,
): ModelDependentPropertyCapacityResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot === 'leaf' || newRoot === 'leaf') return inconclusive();

  const diagnostics: ModelDependentPropertyCapacityDiagnostic[] = [];
  // Preorder over sorted property maps orders paths by segment, then trigger.
  function compare(oldNode: ObjectNode, newNode: ObjectNode, path: readonly string[]): boolean {
    compareCapacity(oldNode, newNode, path, diagnostics);
    for (const [name, field] of newNode.properties) {
      const previous = oldNode.properties.get(name);
      if (!previous) continue;
      if (field === 'leaf' || previous === 'leaf') {
        if (field !== previous) return false;
      } else if (!compare(previous, field, [...path, name])) return false;
    }
    return true;
  }
  if (!compare(oldRoot, newRoot, [])) return inconclusive();
  return {
    validatorVersion: MODEL_DEPENDENT_PROPERTY_CAPACITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
