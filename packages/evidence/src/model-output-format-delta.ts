/** Bounded offline comparison of explicit string format annotations on ModelGuard output schemas. */
export const MODEL_OUTPUT_FORMAT_DELTA_VERSION = '1.0.0';

export type ModelOutputFormatDeltaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-annotated-format';
      readonly path: readonly string[];
      readonly afterFormat: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-format';
      readonly path: readonly string[];
      readonly beforeFormat: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-format';
      readonly path: readonly string[];
      readonly beforeFormat: string;
      readonly afterFormat: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputFormatDeltaResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_FORMAT_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputFormatDeltaDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
interface ValueNode {
  readonly kind: 'value';
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'null';
  readonly format?: string;
}
type SchemaNode = ObjectNode | ValueNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const FORMAT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;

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

function bound(value: unknown): void {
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
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) {
      throw new Error('invalid or oversized input');
    }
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
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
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

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, ['type', 'properties', 'required']) || !isPlainRecord(value.properties))
      return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort()) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const field = extract(value.properties[name], depth + 1);
      if (!field) return null;
      properties.set(name, field);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const required = new Set<string>();
      for (const name of value.required) {
        if (typeof name !== 'string' || !properties.has(name) || required.has(name)) return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (!(PRIMITIVE_TYPES as readonly unknown[]).includes(value.type)) return null;
  if (!hasOnlyKeys(value, value.type === 'string' ? ['type', 'format'] : ['type'])) return null;
  if (value.format !== undefined) {
    if (
      value.type !== 'string' ||
      typeof value.format !== 'string' ||
      !FORMAT_NAME_PATTERN.test(value.format)
    )
      return null;
    return { kind: 'value', type: 'string', format: value.format };
  }
  return { kind: 'value', type: value.type as ValueNode['type'] };
}

function inconclusive(): ModelOutputFormatDeltaResult {
  return {
    validatorVersion: MODEL_OUTPUT_FORMAT_DELTA_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
}

/** Compares explicit format annotations on retained inline string output properties. */
export function compareModelOutputFormats(
  before: unknown,
  after: unknown,
): ModelOutputFormatDeltaResult {
  bound(before);
  bound(after);
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelOutputFormatDeltaDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' || newField.kind === 'object') {
        if (oldField.kind === 'object' && newField.kind === 'object') {
          compare(oldField, newField, path);
        } else {
          incompatibleShape = true;
        }
      } else if (oldField.type !== newField.type) {
        incompatibleShape = true;
      } else if (oldField.type === 'string' && oldField.format !== newField.format) {
        if (oldField.format === undefined) {
          diagnostics.push({
            code: 'newly-annotated-format',
            path,
            afterFormat: newField.format!,
            evidenceLevel: 'model_inferred',
          });
        } else if (newField.format === undefined) {
          diagnostics.push({
            code: 'removed-format',
            path,
            beforeFormat: oldField.format,
            evidenceLevel: 'model_inferred',
          });
        } else {
          diagnostics.push({
            code: 'changed-format',
            path,
            beforeFormat: oldField.format,
            afterFormat: newField.format,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path) || a.code.localeCompare(b.code);
  });
  return {
    validatorVersion: MODEL_OUTPUT_FORMAT_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
