/** Bounded offline comparison of propertyNames constraints on decoded ModelGuard dictionary outputs. */
export const MODEL_OUTPUT_PROPERTY_NAMES_VERSION = '1.0.0';

export type ModelOutputPropertyNameConstraintKind = 'enum' | 'minLength' | 'maxLength';

export type ModelOutputPropertyNamesDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-property-name-constraint';
      readonly path: readonly string[];
      readonly constraintKind: ModelOutputPropertyNameConstraintKind;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'widened-key-min-length';
      readonly path: readonly string[];
      readonly constraintKind: 'minLength';
      readonly beforeMinLength: number;
      readonly afterMinLength: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'widened-key-max-length';
      readonly path: readonly string[];
      readonly constraintKind: 'maxLength';
      readonly beforeMaxLength: number;
      readonly afterMaxLength: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'added-permitted-property-names';
      readonly path: readonly string[];
      readonly constraintKind: 'enum';
      readonly addedCount: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputPropertyNamesResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_PROPERTY_NAMES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputPropertyNamesDiagnostic[];
}

const PRIMITIVE_TYPES: readonly string[] = ['string', 'number', 'integer', 'boolean', 'null'];
const OBJECT_KEYS = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
] as const;
const PROPERTY_NAMES_KEYS = ['enum', 'minLength', 'maxLength'] as const;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;

const isPropertyName = (name: string): boolean => name.length > 0 && name.length <= 128;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
}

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

function readNonNegativeSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isBounded(value: unknown): boolean {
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

interface PropertyNamesConstraint {
  readonly names?: ReadonlySet<string>;
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly mapClosed: boolean;
  readonly propertyNames?: PropertyNamesConstraint;
}

interface PrimitiveNode {
  readonly kind: 'primitive';
}

type SchemaNode = ObjectNode | PrimitiveNode;

function parsePropertyNames(value: unknown): PropertyNamesConstraint | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PROPERTY_NAMES_KEYS)) return null;

  let names: Set<string> | undefined;
  if (Object.hasOwn(value, 'enum')) {
    if (!Array.isArray(value.enum) || value.enum.length === 0) return null;
    names = new Set<string>();
    for (const item of value.enum) {
      if (typeof item !== 'string' || item.length > MAX_STRING_LENGTH) return null;
      names.add(item);
    }
  }

  let minLength: number | undefined;
  if (Object.hasOwn(value, 'minLength')) {
    const parsed = readNonNegativeSafeInteger(value.minLength);
    if (parsed === null) return null;
    minLength = parsed;
  }

  let maxLength: number | undefined;
  if (Object.hasOwn(value, 'maxLength')) {
    const parsed = readNonNegativeSafeInteger(value.maxLength);
    if (parsed === null) return null;
    maxLength = parsed;
  }

  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) return null;

  return {
    ...(names === undefined ? {} : { names }),
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
  };
}

function parseSchema(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      Object.keys(value).length !== 1 ||
      typeof value.type !== 'string' ||
      !PRIMITIVE_TYPES.includes(value.type)
    )
      return null;
    return { kind: 'primitive' };
  }
  if (
    !hasOnlyKeys(value, OBJECT_KEYS) ||
    (value.properties !== undefined && !isPlainRecord(value.properties))
  )
    return null;

  const properties = new Map<string, SchemaNode>();
  const rawProperties = value.properties ?? {};
  for (const name of Object.keys(rawProperties).sort(compareStrings)) {
    if (!isPropertyName(name)) return null;
    const parsed = parseSchema(rawProperties[name], depth + 1);
    if (!parsed) return null;
    properties.set(name, parsed);
  }

  const required = value.required;
  if (required !== undefined) {
    if (!Array.isArray(required)) return null;
    const seen = new Set<string>();
    for (const name of required) {
      if (
        typeof name !== 'string' ||
        !isPropertyName(name) ||
        !properties.has(name) ||
        seen.has(name)
      )
        return null;
      seen.add(name);
    }
  }

  let mapClosed = false;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false) {
      mapClosed = true;
    } else {
      const mapSchema = value.additionalProperties;
      if (
        !isPlainRecord(mapSchema) ||
        Object.keys(mapSchema).length !== 1 ||
        typeof mapSchema.type !== 'string' ||
        !PRIMITIVE_TYPES.includes(mapSchema.type)
      )
        return null;
    }
  }

  let propertyNames: PropertyNamesConstraint | undefined;
  if (Object.hasOwn(value, 'propertyNames')) {
    const parsed = parsePropertyNames(value.propertyNames);
    if (!parsed) return null;
    propertyNames = parsed;
  }

  return {
    kind: 'object',
    properties,
    mapClosed,
    ...(propertyNames === undefined ? {} : { propertyNames }),
  };
}

function inconclusive(): ModelOutputPropertyNamesResult {
  return {
    validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function compareConstraints(
  before: PropertyNamesConstraint,
  after: PropertyNamesConstraint | undefined,
  path: readonly string[],
  diagnostics: ModelOutputPropertyNamesDiagnostic[],
): void {
  if (before.names !== undefined) {
    if (after?.names === undefined) {
      diagnostics.push({
        code: 'removed-property-name-constraint',
        path,
        constraintKind: 'enum',
        evidenceLevel: 'model_inferred',
      });
    } else {
      let addedCount = 0;
      for (const name of after.names) {
        if (!before.names.has(name)) addedCount++;
      }
      if (addedCount > 0) {
        diagnostics.push({
          code: 'added-permitted-property-names',
          path,
          constraintKind: 'enum',
          addedCount,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  if (before.minLength !== undefined && before.minLength > 0) {
    if (after?.minLength === undefined) {
      diagnostics.push({
        code: 'removed-property-name-constraint',
        path,
        constraintKind: 'minLength',
        evidenceLevel: 'model_inferred',
      });
    } else if (after.minLength < before.minLength) {
      diagnostics.push({
        code: 'widened-key-min-length',
        path,
        constraintKind: 'minLength',
        beforeMinLength: before.minLength,
        afterMinLength: after.minLength,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  if (before.maxLength !== undefined) {
    if (after?.maxLength === undefined) {
      diagnostics.push({
        code: 'removed-property-name-constraint',
        path,
        constraintKind: 'maxLength',
        evidenceLevel: 'model_inferred',
      });
    } else if (after.maxLength > before.maxLength) {
      diagnostics.push({
        code: 'widened-key-max-length',
        path,
        constraintKind: 'maxLength',
        beforeMaxLength: before.maxLength,
        afterMaxLength: after.maxLength,
        evidenceLevel: 'model_inferred',
      });
    }
  }
}

/** Compares explicit propertyNames constraints on retained dictionary outputs without inferring overall compatibility. */
export function compareModelOutputPropertyNames(
  before: unknown,
  after: unknown,
): ModelOutputPropertyNamesResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = parseSchema(before);
  const newRoot = parseSchema(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelOutputPropertyNamesDiagnostic[] = [];
  let incompatibleShape = false;

  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    if (oldObject.propertyNames !== undefined && !newObject.mapClosed) {
      compareConstraints(oldObject.propertyNames, newObject.propertyNames, parent, diagnostics);
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, [...parent, name]);
      } else if (oldField.kind !== newField.kind) {
        incompatibleShape = true;
      }
    }
  }

  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathDelta = comparePath(a.path, b.path);
    if (pathDelta !== 0) return pathDelta;
    const kindDelta = compareStrings(a.constraintKind, b.constraintKind);
    if (kindDelta !== 0) return kindDelta;
    return compareStrings(a.code, b.code);
  });

  return {
    validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
