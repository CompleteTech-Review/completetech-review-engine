/** Bounded offline comparison of explicit string item formats in ModelGuard arrays. */
export const MODEL_OUTPUT_COLLECTION_FORMAT_VERSION = '1.0.0';

export type ModelOutputCollectionFormatDiagnostic =
  | {
      readonly code: 'lost-format';
      readonly path: readonly string[];
      readonly beforeFormat: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'replaced-format';
      readonly path: readonly string[];
      readonly beforeFormat: string;
      readonly afterFormat: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputCollectionFormatResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_COLLECTION_FORMAT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputCollectionFormatDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
}
interface ArrayNode {
  readonly kind: 'array';
  readonly item: Node | null;
}
interface StringNode {
  readonly kind: 'string';
  readonly format?: string;
}
interface OtherNode {
  readonly kind: 'other';
  readonly type: string;
}
type Node = ObjectNode | ArrayNode | StringNode | OtherNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const DIALECTS = new Set([
  'http://json-schema.org/draft-07/schema#',
  'https://json-schema.org/draft/2019-09/schema',
  'https://json-schema.org/draft/2020-12/schema',
]);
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

function extract(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value) || typeof value.type !== 'string') return null;
  if (value.type === 'object') {
    const objectKeys =
      depth === 0
        ? ['type', 'properties', 'required', '$schema']
        : ['type', 'properties', 'required'];
    if (!onlyKeys(value, objectKeys) || !isRecord(value.properties)) return null;
    const properties = new Map<string, Node>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (name.length === 0 || name.length > 128) return null;
      const child = extract(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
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
  if (value.type === 'array') {
    if (!onlyKeys(value, ['type', 'items'])) return null;
    if (value.items === undefined) return { kind: 'array', item: null };
    const item = extract(value.items, depth + 1);
    if (!item || item.kind === 'object' || item.kind === 'array') return null;
    return { kind: 'array', item };
  }
  if (value.type === 'string') {
    if (!onlyKeys(value, ['type', 'format'])) return null;
    if (value.format !== undefined && typeof value.format !== 'string') return null;
    return {
      kind: 'string',
      ...(typeof value.format === 'string' ? { format: value.format } : {}),
    };
  }
  if (['number', 'integer', 'boolean', 'null'].includes(value.type) && onlyKeys(value, ['type']))
    return { kind: 'other', type: value.type };
  return null;
}

function inconclusive(): ModelOutputCollectionFormatResult {
  return {
    validatorVersion: MODEL_OUTPUT_COLLECTION_FORMAT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares format annotations on retained homogeneous string arrays in decoded object schemas. */
export function compareModelOutputCollectionFormat(
  before: unknown,
  after: unknown,
): ModelOutputCollectionFormatResult {
  checkBounded(before);
  checkBounded(after);
  if (
    (isRecord(before) && before.$schema !== undefined && !DIALECTS.has(before.$schema as string)) ||
    (isRecord(after) && after.$schema !== undefined && !DIALECTS.has(after.$schema as string))
  )
    return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelOutputCollectionFormatDiagnostic[] = [];
  let uncertain = false;
  function compare(oldNode: ObjectNode, newNode: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldNode.properties) {
      const newField = newNode.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (oldField.kind === 'array' && newField.kind === 'array') {
        if (oldField.item === null || newField.item === null) {
          uncertain = true;
        } else if (oldField.item.kind === 'string' && newField.item.kind === 'string') {
          const beforeFormat = oldField.item.format;
          const afterFormat = newField.item.format;
          if (beforeFormat && !afterFormat)
            diagnostics.push({
              code: 'lost-format',
              path: [...path, '$item'],
              beforeFormat,
              evidenceLevel: 'model_inferred',
            });
          else if (beforeFormat && afterFormat && beforeFormat !== afterFormat)
            diagnostics.push({
              code: 'replaced-format',
              path: [...path, '$item'],
              beforeFormat,
              afterFormat,
              evidenceLevel: 'model_inferred',
            });
        } else if (
          oldField.item.kind !== 'other' ||
          newField.item.kind !== 'other' ||
          oldField.item.type !== newField.item.type
        ) {
          uncertain = true;
        }
      } else if (oldField.kind === 'object' || newField.kind === 'object') {
        uncertain = true;
      } else if (oldField.kind === 'array' || newField.kind === 'array') {
        uncertain = true;
      }
    }
  }
  compare(oldRoot, newRoot, []);
  if (uncertain) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    for (let index = 0; index < Math.min(a.path.length, b.path.length); index++) {
      const delta = compareStrings(a.path[index]!, b.path[index]!);
      if (delta) return delta;
    }
    return a.path.length - b.path.length || compareStrings(a.code, b.code);
  });
  return {
    validatorVersion: MODEL_OUTPUT_COLLECTION_FORMAT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
