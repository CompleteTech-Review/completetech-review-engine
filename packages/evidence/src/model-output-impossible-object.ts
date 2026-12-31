/** Bounded offline comparison of impossible inline ModelGuard object output schemas. */
export const MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION = '1.0.0';

export type ModelOutputImpossibleObjectDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'required-exceeds-max-properties';
      readonly path: readonly string[];
      readonly requiredCount: number;
      readonly maxProperties: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'min-properties-exceeds-possible-keys';
      readonly path: readonly string[];
      readonly minProperties: number;
      readonly possibleKeys: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputImpossibleObjectResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputImpossibleObjectDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly closed: boolean;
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
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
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
      Object.keys(value).length === 1
    )
      return { kind: 'leaf' };
    return null;
  }
  const allowed = [
    'type',
    'properties',
    'required',
    'minProperties',
    'maxProperties',
    'additionalProperties',
  ];
  if (!Object.keys(value).every((key) => allowed.includes(key)) || !isPlainRecord(value.properties))
    return null;
  const minProperties = value.minProperties === undefined ? undefined : value.minProperties;
  const maxProperties = value.maxProperties === undefined ? undefined : value.maxProperties;
  for (const bound of [minProperties, maxProperties]) {
    if (bound !== undefined && (!Number.isSafeInteger(bound) || (bound as number) < 0)) return null;
  }
  if (
    minProperties !== undefined &&
    maxProperties !== undefined &&
    (minProperties as number) > (maxProperties as number)
  )
    return null;
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
    return null;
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
      if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name)) return null;
      required.add(name);
    }
  }
  const closed = value.additionalProperties === false;
  if (closed && [...required].some((name) => !properties.has(name))) return null;
  return {
    kind: 'object',
    properties,
    required,
    closed,
    ...(minProperties === undefined ? {} : { minProperties: minProperties as number }),
    ...(maxProperties === undefined ? {} : { maxProperties: maxProperties as number }),
  };
}

function inconclusive(): ModelOutputImpossibleObjectResult {
  return {
    validatorVersion: MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const delta = compareStrings(a[i]!, b[i]!);
    if (delta) return delta;
  }
  return a.length - b.length;
}

/** Reports only contradictions newly introduced on retained inline object paths. */
export function compareModelOutputImpossibleObjects(
  before: unknown,
  after: unknown,
): ModelOutputImpossibleObjectResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelOutputImpossibleObjectDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, path: readonly string[]): void {
    const requiredCount = newObject.required.size;
    const oldRequiredCount = oldObject.required.size;
    if (
      newObject.maxProperties !== undefined &&
      requiredCount > newObject.maxProperties &&
      !(oldObject.maxProperties !== undefined && oldRequiredCount > oldObject.maxProperties)
    ) {
      diagnostics.push({
        code: 'required-exceeds-max-properties',
        path,
        requiredCount,
        maxProperties: newObject.maxProperties,
        evidenceLevel: 'model_inferred',
      });
    }
    if (
      newObject.closed &&
      newObject.minProperties !== undefined &&
      newObject.properties.size < newObject.minProperties &&
      !(
        oldObject.closed &&
        oldObject.minProperties !== undefined &&
        oldObject.properties.size < oldObject.minProperties
      )
    ) {
      diagnostics.push({
        code: 'min-properties-exceeds-possible-keys',
        path,
        minProperties: newObject.minProperties,
        possibleKeys: newObject.properties.size,
        evidenceLevel: 'model_inferred',
      });
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object')
        compare(oldField, newField, [...path, name]);
      else if (oldField.kind !== newField.kind) incompatibleShape = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path) || compareStrings(a.code, b.code);
  });
  return {
    validatorVersion: MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
