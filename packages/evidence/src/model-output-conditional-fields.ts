/** Bounded offline comparison of conditional required fields in decoded ModelGuard schemas. */
export const MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION = '1.0.0';

export type ModelOutputConditionalFieldsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'added-conditional-required-field' | 'removed-conditional-required-field';
      readonly path: readonly string[];
      readonly discriminator: string;
      readonly branch: 'then' | 'else';
      readonly field: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputConditionalFieldsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputConditionalFieldsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
  readonly condition?: { readonly discriminator: string; readonly value: Primitive };
  readonly thenFields: ReadonlySet<string>;
  readonly elseFields: ReadonlySet<string>;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type SchemaNode = ObjectNode | LeafNode;
type Primitive = string | number | boolean | null;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}
function keysAre(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function primitive(value: unknown): value is Primitive {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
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
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const array = Array.isArray(node);
    const ownKeys = Reflect.ownKeys(node);
    if (
      ownKeys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || ownKeys.length !== node.length + 1))
    )
      return false;
    for (const key of ownKeys) {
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

function names(
  value: unknown,
  properties: ReadonlyMap<string, SchemaNode>,
  allowEmpty = true,
): ReadonlySet<string> | null {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return null;
  const result = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || !NAME.test(name) || !properties.has(name) || result.has(name))
      return null;
    result.add(name);
  }
  return result;
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !record(value)) return null;
  if (value.type !== 'object') {
    if (
      typeof value.type === 'string' &&
      (TYPES as readonly string[]).includes(value.type) &&
      keysAre(value, ['type'])
    )
      return { kind: 'leaf' };
    return null;
  }
  if (
    !keysAre(value, ['type', 'properties', 'required', 'if', 'then', 'else']) ||
    !record(value.properties)
  )
    return null;
  const properties = new Map<string, SchemaNode>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const child = extract(value.properties[name], depth + 1);
    if (!child) return null;
    properties.set(name, child);
  }
  const required =
    value.required === undefined ? new Set<string>() : names(value.required, properties);
  if (!required) return null;
  let condition: ObjectNode['condition'];
  const thenFields = new Set<string>();
  const elseFields = new Set<string>();
  if (value.if !== undefined || value.then !== undefined || value.else !== undefined) {
    if (
      value.if === undefined ||
      (!('then' in value) && !('else' in value)) ||
      !record(value.if) ||
      !keysAre(value.if, ['properties', 'required']) ||
      !record(value.if.properties) ||
      Object.keys(value.if.properties).length !== 1 ||
      !Array.isArray(value.if.required) ||
      value.if.required.length !== 1
    )
      return null;
    const discriminator = Object.keys(value.if.properties)[0]!;
    if (
      !NAME.test(discriminator) ||
      !properties.has(discriminator) ||
      value.if.required[0] !== discriminator
    )
      return null;
    const test = value.if.properties[discriminator];
    if (!record(test) || !keysAre(test, ['const']) || !('const' in test) || !primitive(test.const))
      return null;
    condition = { discriminator, value: test.const };
    for (const branch of ['then', 'else'] as const) {
      if (!(branch in value)) continue;
      const schema = value[branch];
      if (!record(schema) || !keysAre(schema, ['required']) || !('required' in schema)) return null;
      const fields = names(schema.required, properties);
      if (!fields) return null;
      if (branch === 'then') for (const field of fields) thenFields.add(field);
      else for (const field of fields) elseFields.add(field);
    }
  }
  return {
    kind: 'object',
    properties,
    required,
    ...(condition === undefined ? {} : { condition }),
    thenFields,
    elseFields,
  };
}

function inconclusive(): ModelOutputConditionalFieldsResult {
  return {
    validatorVersion: MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return compareStrings(a[i]!, b[i]!);
  return a.length - b.length;
}

/** Compares identical discriminator conditions at retained inline object paths. */
export function compareModelOutputConditionalFields(
  before: unknown,
  after: unknown,
): ModelOutputConditionalFieldsResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelOutputConditionalFieldsDiagnostic[] = [];
  let invalid = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, path: readonly string[]) {
    if (Boolean(oldObject.condition) !== Boolean(newObject.condition)) {
      invalid = true;
      return;
    }
    if (oldObject.condition && newObject.condition) {
      const a = oldObject.condition;
      const b = newObject.condition;
      if (
        a.discriminator !== b.discriminator ||
        typeof a.value !== typeof b.value ||
        !Object.is(a.value, b.value)
      ) {
        invalid = true;
        return;
      }
      for (const branch of ['then', 'else'] as const) {
        const oldFields = branch === 'then' ? oldObject.thenFields : oldObject.elseFields;
        const newFields = branch === 'then' ? newObject.thenFields : newObject.elseFields;
        for (const field of [...newFields].sort(compareStrings)) {
          if (
            !oldFields.has(field) &&
            !oldObject.required.has(field) &&
            !newObject.required.has(field)
          )
            diagnostics.push({
              code: 'added-conditional-required-field',
              path,
              discriminator: a.discriminator,
              branch,
              field,
              evidenceLevel: 'model_inferred',
            });
        }
        for (const field of [...oldFields].sort(compareStrings)) {
          if (
            !newFields.has(field) &&
            !oldObject.required.has(field) &&
            !newObject.required.has(field)
          )
            diagnostics.push({
              code: 'removed-conditional-required-field',
              path,
              discriminator: a.discriminator,
              branch,
              field,
              evidenceLevel: 'model_inferred',
            });
        }
      }
    }
    for (const [name, oldChild] of oldObject.properties) {
      const newChild = newObject.properties.get(name);
      if (!newChild) continue;
      if (oldChild.kind === 'object' && newChild.kind === 'object')
        compare(oldChild, newChild, [...path, name]);
      else if (oldChild.kind !== newChild.kind) invalid = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (invalid) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return (
      comparePath(a.path, b.path) ||
      compareStrings(a.discriminator, b.discriminator) ||
      compareStrings(a.branch, b.branch) ||
      compareStrings(a.field, b.field) ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: MODEL_OUTPUT_CONDITIONAL_FIELDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
