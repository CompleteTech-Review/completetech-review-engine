/** Bounded offline comparison of dependentRequired on decoded ModelGuard inline object schemas. */
export const MODEL_REQUIRED_DEPENDENCIES_VERSION = '1.0.0';

export type ModelRequiredDependencyDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'added-required-dependency' | 'removed-required-dependency';
      readonly path: readonly string[];
      readonly trigger: string;
      readonly requiredProperty: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelRequiredDependenciesResult {
  readonly validatorVersion: typeof MODEL_REQUIRED_DEPENDENCIES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelRequiredDependencyDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
  readonly dependentRequired: ReadonlyMap<string, ReadonlySet<string>>;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type SchemaNode = ObjectNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required', 'dependentRequired'] as const;
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const EMPTY_SET: ReadonlySet<string> = new Set();

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      typeof value.type === 'string' &&
      (LEAF_TYPES as readonly string[]).includes(value.type) &&
      hasOnlyKeys(value, ['type'])
    )
      return { kind: 'leaf' };
    return null;
  }
  if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
  const properties = new Map<string, SchemaNode>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = extract(value.properties[name], depth + 1);
    if (!field) return null;
    properties.set(name, field);
  }
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !PROPERTY_NAME_PATTERN.test(name) ||
        !properties.has(name) ||
        required.has(name)
      )
        return null;
      required.add(name);
    }
  }
  const dependentRequired = new Map<string, ReadonlySet<string>>();
  if (value.dependentRequired !== undefined) {
    if (!isPlainRecord(value.dependentRequired)) return null;
    for (const trigger of Object.keys(value.dependentRequired).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(trigger) || !properties.has(trigger)) return null;
      const targets = value.dependentRequired[trigger];
      if (!Array.isArray(targets)) return null;
      const seen = new Set<string>();
      const effective = new Set<string>();
      for (const target of targets) {
        if (
          typeof target !== 'string' ||
          !PROPERTY_NAME_PATTERN.test(target) ||
          !properties.has(target) ||
          seen.has(target)
        )
          return null;
        seen.add(target);
        // Self references in dependentRequired are tautologies once the trigger is present.
        if (target !== trigger) effective.add(target);
      }
      if (effective.size > 0) dependentRequired.set(trigger, effective);
    }
  }
  return { kind: 'object', properties, required, dependentRequired };
}

function inconclusive(): ModelRequiredDependenciesResult {
  return {
    validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return compareStrings(a[index]!, b[index]!);
  }
  return a.length - b.length;
}

/** Compares dependentRequired transitions on retained inline object paths only. */
export function compareModelRequiredDependencies(
  before: unknown,
  after: unknown,
): ModelRequiredDependenciesResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelRequiredDependencyDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]) {
    const triggers = new Set<string>([
      ...oldObject.dependentRequired.keys(),
      ...newObject.dependentRequired.keys(),
    ]);
    for (const trigger of [...triggers].sort(compareStrings)) {
      const oldTargets = oldObject.dependentRequired.get(trigger) ?? EMPTY_SET;
      const newTargets = newObject.dependentRequired.get(trigger) ?? EMPTY_SET;
      for (const requiredProperty of [...newTargets].sort(compareStrings)) {
        if (
          !oldTargets.has(requiredProperty) &&
          !oldObject.required.has(requiredProperty) &&
          !newObject.required.has(requiredProperty)
        ) {
          diagnostics.push({
            code: 'added-required-dependency',
            path: parent,
            trigger,
            requiredProperty,
            evidenceLevel: 'model_inferred',
          });
        }
      }
      for (const requiredProperty of [...oldTargets].sort(compareStrings)) {
        if (
          !newTargets.has(requiredProperty) &&
          !oldObject.required.has(requiredProperty) &&
          !newObject.required.has(requiredProperty)
        ) {
          diagnostics.push({
            code: 'removed-required-dependency',
            path: parent,
            trigger,
            requiredProperty,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, [...parent, name]);
      } else if (oldField.kind !== newField.kind) incompatibleShape = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return (
      comparePath(a.path, b.path) ||
      compareStrings(a.trigger, b.trigger) ||
      compareStrings(a.requiredProperty, b.requiredProperty) ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
