/** Bounded offline comparison of explicitly ordered JSON Schema tuple outputs for ModelGuard. */
export const MODEL_OUTPUT_TUPLE_SHAPE_VERSION = '1.0.0';
export const MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelOutputTuplePrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelOutputTuplePathSegment =
  | { readonly kind: 'property'; readonly name: string }
  | { readonly kind: 'tuple'; readonly index: number };

export type ModelOutputTupleSchemaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'changed-primitive-type';
      readonly path: readonly ModelOutputTuplePathSegment[];
      readonly beforeType: ModelOutputTuplePrimitiveType;
      readonly afterType: ModelOutputTuplePrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-tuple-position';
      readonly path: readonly ModelOutputTuplePathSegment[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'newly-constrained-trailing-position';
      readonly path: readonly ModelOutputTuplePathSegment[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'newly-disallowed-trailing-items';
      readonly path: readonly ModelOutputTuplePathSegment[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputTupleSchemaResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_TUPLE_SHAPE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputTupleSchemaDiagnostic[];
}

interface TupleNode {
  readonly kind: 'tuple';
  readonly prefixItems: readonly SchemaNode[];
  readonly allowTrailingItems: boolean;
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: ModelOutputTuplePrimitiveType;
}
type SchemaNode = TupleNode | ObjectNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TUPLE_KEYS = ['type', 'prefixItems', 'items'] as const;
const ROOT_TUPLE_KEYS = ['$schema', ...TUPLE_KEYS] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const ROOT_OBJECT_KEYS = ['$schema', ...OBJECT_KEYS] as const;
const PRIMITIVE_KEYS = ['type'] as const;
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

function isPrimitiveType(value: unknown): value is ModelOutputTuplePrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function extractNode(value: unknown, depth: number, isRoot: boolean): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (isRoot && value.$schema !== MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT) return null;

  if (value.type === 'array') {
    const allowed = isRoot ? ROOT_TUPLE_KEYS : TUPLE_KEYS;
    if (!hasOnlyKeys(value, allowed)) return null;
    if (!Array.isArray(value.prefixItems) || value.prefixItems.length === 0) return null;
    if (typeof value.items !== 'boolean') return null;
    const prefixItems: SchemaNode[] = [];
    for (const item of value.prefixItems) {
      const extracted = extractNode(item, depth + 1, false);
      if (!extracted) return null;
      prefixItems.push(extracted);
    }
    return {
      kind: 'tuple',
      prefixItems,
      allowTrailingItems: value.items,
    };
  }

  if (value.type === 'object') {
    const allowed = isRoot ? ROOT_OBJECT_KEYS : OBJECT_KEYS;
    if (!hasOnlyKeys(value, allowed) || !isPlainRecord(value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const field = extractNode(value.properties[name], depth + 1, false);
      if (!field) return null;
      properties.set(name, field);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const required = new Set<string>();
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
    return { kind: 'object', properties };
  }

  if (isRoot || !hasOnlyKeys(value, PRIMITIVE_KEYS) || !isPrimitiveType(value.type)) return null;
  return { kind: 'primitive', type: value.type };
}

function inconclusive(): ModelOutputTupleSchemaResult {
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_SHAPE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function compareSegment(a: ModelOutputTuplePathSegment, b: ModelOutputTuplePathSegment): number {
  if (a.kind !== b.kind) return a.kind === 'property' ? -1 : 1;
  if (a.kind === 'property' && b.kind === 'property') return compareStrings(a.name, b.name);
  if (a.kind === 'tuple' && b.kind === 'tuple') return a.index - b.index;
  return 0;
}

function comparePath(
  a: readonly ModelOutputTuplePathSegment[],
  b: readonly ModelOutputTuplePathSegment[],
): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const diff = compareSegment(a[index]!, b[index]!);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/** Compares explicitly ordered tuple outputs in the narrow Draft 2020-12 prefixItems subset. */
export function compareModelOutputTupleSchemas(
  before: unknown,
  after: unknown,
): ModelOutputTupleSchemaResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extractNode(before, 0, true);
  const newRoot = extractNode(after, 0, true);
  if (!oldRoot || !newRoot || oldRoot.kind === 'primitive' || newRoot.kind === 'primitive') {
    return inconclusive();
  }

  const diagnostics: ModelOutputTupleSchemaDiagnostic[] = [];
  let incompatibleShape = false;

  function compare(
    oldNode: SchemaNode,
    newNode: SchemaNode,
    path: readonly ModelOutputTuplePathSegment[],
  ): void {
    if (oldNode.kind === 'primitive' && newNode.kind === 'primitive') {
      if (oldNode.type !== newNode.type) {
        diagnostics.push({
          code: 'changed-primitive-type',
          path,
          beforeType: oldNode.type,
          afterType: newNode.type,
          evidenceLevel: 'model_inferred',
        });
      }
      return;
    }

    if (oldNode.kind === 'tuple' && newNode.kind === 'tuple') {
      if (oldNode.allowTrailingItems && !newNode.allowTrailingItems) {
        diagnostics.push({
          code: 'newly-disallowed-trailing-items',
          path,
          evidenceLevel: 'model_inferred',
        });
      }
      const commonLength = Math.min(oldNode.prefixItems.length, newNode.prefixItems.length);
      for (let index = 0; index < commonLength; index++) {
        compare(oldNode.prefixItems[index]!, newNode.prefixItems[index]!, [
          ...path,
          { kind: 'tuple', index },
        ]);
      }
      for (let index = commonLength; index < oldNode.prefixItems.length; index++) {
        diagnostics.push({
          code: 'removed-tuple-position',
          path: [...path, { kind: 'tuple', index }],
          evidenceLevel: 'model_inferred',
        });
      }
      if (oldNode.allowTrailingItems) {
        for (let index = commonLength; index < newNode.prefixItems.length; index++) {
          diagnostics.push({
            code: 'newly-constrained-trailing-position',
            path: [...path, { kind: 'tuple', index }],
            evidenceLevel: 'model_inferred',
          });
        }
      }
      return;
    }

    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldField] of oldNode.properties) {
        const newField = newNode.properties.get(name);
        if (!newField) continue;
        compare(oldField, newField, [...path, { kind: 'property', name }]);
      }
      return;
    }

    incompatibleShape = true;
  }

  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path) || compareStrings(a.code, b.code);
  });

  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_SHAPE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
