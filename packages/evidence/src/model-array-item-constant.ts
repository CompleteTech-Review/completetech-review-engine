/** Bounded offline comparison of explicit constants on primitive array items. */
export const MODEL_ARRAY_ITEM_CONSTANT_VERSION = '1.0.0';

export type ModelArrayItemConstantDiagnostic =
  | {
      readonly kind: 'constant-added' | 'constant-removed' | 'constant-replaced';
      /** Escaped JSON Pointer path ending in the reserved `$item` segment. */
      readonly path: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly kind: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayItemConstantResult {
  readonly validatorVersion: typeof MODEL_ARRAY_ITEM_CONSTANT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayItemConstantDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
}
interface ArrayNode {
  readonly kind: 'array';
  readonly item: PrimitiveNode;
}
interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: string;
  readonly hasConst: boolean;
  readonly constant?: string | number | boolean | null;
}
type Node = ObjectNode | ArrayNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = ['type', 'items', 'minItems', 'maxItems'] as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 128 &&
    [...name].every((character) => {
      const code = character.codePointAt(0)!;
      return code > 0x1f && code !== 0x7f;
    })
  );
}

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

function checkBounded(value: unknown): void {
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

function primitive(value: unknown): PrimitiveNode | null {
  if (!isRecord(value) || !onlyKeys(value, ['type', 'const']) || typeof value.type !== 'string')
    return null;
  if (!(PRIMITIVE_TYPES as readonly string[]).includes(value.type)) return null;
  const hasConst = Object.hasOwn(value, 'const');
  const constant = value.const;
  if (
    hasConst &&
    !(
      (value.type === 'string' && typeof constant === 'string') ||
      (value.type === 'boolean' && typeof constant === 'boolean') ||
      (value.type === 'null' && constant === null) ||
      ((value.type === 'number' || value.type === 'integer') &&
        typeof constant === 'number' &&
        Number.isFinite(constant) &&
        (value.type !== 'integer' || Number.isInteger(constant)))
    )
  )
    return null;
  return {
    kind: 'primitive',
    type: value.type,
    hasConst,
    ...(hasConst ? { constant: constant as string | number | boolean | null } : {}),
  };
}

function extract(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type === 'object') {
    if (!onlyKeys(value, OBJECT_KEYS) || !isRecord(value.properties)) return null;
    const properties = new Map<string, Node>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!validName(name)) return null;
      const child = extract(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const required = new Set<string>();
      for (const name of value.required) {
        if (
          typeof name !== 'string' ||
          !validName(name) ||
          !properties.has(name) ||
          required.has(name)
        )
          return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (value.type === 'array') {
    if (!onlyKeys(value, ARRAY_KEYS)) return null;
    const minItems = value.minItems;
    const maxItems = value.maxItems;
    if (
      (minItems !== undefined && (!Number.isSafeInteger(minItems) || (minItems as number) < 0)) ||
      (maxItems !== undefined && (!Number.isSafeInteger(maxItems) || (maxItems as number) < 0)) ||
      (minItems !== undefined &&
        maxItems !== undefined &&
        (minItems as number) > (maxItems as number))
    )
      return null;
    const item = primitive(value.items);
    return item ? { kind: 'array', item } : null;
  }
  return primitive(value);
}

function inconclusive(): ModelArrayItemConstantResult {
  return {
    validatorVersion: MODEL_ARRAY_ITEM_CONSTANT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ kind: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1');

/** Compares explicit primitive constants on retained inline arrays in decoded object schemas. */
export function compareModelArrayItemConstant(
  before: unknown,
  after: unknown,
): ModelArrayItemConstantResult {
  checkBounded(before);
  checkBounded(after);
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelArrayItemConstantDiagnostic[] = [];
  let incompatible = false;
  function compare(oldNode: ObjectNode, newNode: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldNode.properties) {
      const newField = newNode.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object')
        compare(oldField, newField, path);
      else if (oldField.kind === 'array' && newField.kind === 'array') {
        const oldItem = oldField.item;
        const newItem = newField.item;
        if (oldItem.type !== newItem.type) {
          incompatible = true;
          continue;
        }
        if (oldItem.hasConst === newItem.hasConst) {
          if (oldItem.hasConst && oldItem.constant !== newItem.constant)
            diagnostics.push({
              kind: 'constant-replaced',
              path: `/${[...path.map(escapePointer), '$item'].join('/')}`,
              evidenceLevel: 'model_inferred',
            });
        } else {
          diagnostics.push({
            kind: newItem.hasConst ? 'constant-added' : 'constant-removed',
            path: `/${[...path.map(escapePointer), '$item'].join('/')}`,
            evidenceLevel: 'model_inferred',
          });
        }
      } else if (
        oldField.kind === 'object' ||
        newField.kind === 'object' ||
        oldField.kind !== newField.kind ||
        (oldField.kind === 'primitive' &&
          newField.kind === 'primitive' &&
          oldField.type !== newField.type)
      )
        incompatible = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return compareStrings(a.path, b.path) || compareStrings(a.kind, b.kind);
  });
  return {
    validatorVersion: MODEL_ARRAY_ITEM_CONSTANT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
