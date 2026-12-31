/** Bounded offline comparison of string enum constraints on dictionary values. */
export const MODEL_MAP_ENUM_EXPANSION_VERSION = '1.0.0';

export type ModelMapEnumExpansionDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'map-enum-expanded';
      readonly path: readonly string[];
      readonly addedCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'map-enum-constraint-removed';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelMapEnumExpansionResult {
  readonly validatorVersion: typeof MODEL_MAP_ENUM_EXPANSION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelMapEnumExpansionDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_DIAGNOSTICS = 512;
const PRIMITIVES = new Set(['string', 'number', 'integer', 'boolean', 'null']);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const keys = Reflect.ownKeys(node);
    const array = Array.isArray(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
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

interface Primitive {
  readonly kind: 'primitive';
  readonly type: string;
}
interface ObjectSchema {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Schema>;
  readonly additional?:
    Primitive | { readonly kind: 'string-map'; readonly values?: ReadonlySet<string> } | false;
}
type Schema = Primitive | ObjectSchema;

function parse(value: unknown, depth = 0): Schema | null {
  if (!record(value) || depth > MAX_DEPTH) return null;
  if (value.type !== 'object') {
    if (
      Object.keys(value).length !== 1 ||
      typeof value.type !== 'string' ||
      !PRIMITIVES.has(value.type)
    )
      return null;
    return { kind: 'primitive', type: value.type };
  }
  if (
    Object.keys(value).some(
      (key) => !['type', 'properties', 'required', 'additionalProperties'].includes(key),
    )
  )
    return null;
  if (value.properties !== undefined && !record(value.properties)) return null;
  const properties = new Map<string, Schema>();
  for (const name of Object.keys(value.properties ?? {}).sort()) {
    if (!name || name.length > 128) return null;
    const child = parse((value.properties as Record<string, unknown>)[name], depth + 1);
    if (!child) return null;
    properties.set(name, child);
  }
  if (value.required !== undefined) {
    if (
      !Array.isArray(value.required) ||
      new Set(value.required).size !== value.required.length ||
      value.required.some((name) => typeof name !== 'string' || !properties.has(name))
    )
      return null;
  }
  let additional: ObjectSchema['additional'];
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false) additional = false;
    else {
      const raw = value.additionalProperties;
      if (!record(raw) || typeof raw.type !== 'string' || !PRIMITIVES.has(raw.type)) return null;
      if (raw.type === 'string' && Object.hasOwn(raw, 'enum')) {
        const rawEnum = raw.enum;
        if (
          Object.keys(raw).some((key) => key !== 'type' && key !== 'enum') ||
          !Array.isArray(rawEnum) ||
          rawEnum.length === 0 ||
          Array.from({ length: rawEnum.length }, (_, index) => rawEnum[index]).some(
            (entry) => typeof entry !== 'string' || entry.length > MAX_STRING_LENGTH,
          ) ||
          new Set(rawEnum).size !== rawEnum.length
        )
          return null;
        const enumValues = rawEnum as string[];
        additional = { kind: 'string-map', values: new Set(enumValues) };
      } else {
        if (Object.keys(raw).length !== 1) return null;
        additional =
          raw.type === 'string' ? { kind: 'string-map' } : { kind: 'primitive', type: raw.type };
      }
    }
  }
  return { kind: 'object', properties, ...(additional === undefined ? {} : { additional }) };
}

function inconclusive(): ModelMapEnumExpansionResult {
  return {
    validatorVersion: MODEL_MAP_ENUM_EXPANSION_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares only explicit, inline string-valued dictionary schemas. */
export function compareModelMapEnumExpansion(
  before: unknown,
  after: unknown,
): ModelMapEnumExpansionResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldRoot = parse(before);
  const newRoot = parse(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelMapEnumExpansionDiagnostic[] = [];
  function compare(oldNode: ObjectSchema, newNode: ObjectSchema, path: readonly string[]): boolean {
    const oldAdditional = oldNode.additional;
    if (oldAdditional && oldAdditional.kind === 'string-map' && oldAdditional.values) {
      const next = newNode.additional;
      if (!next || next.kind !== 'string-map') return false;
      if (!next.values) {
        diagnostics.push({
          code: 'map-enum-constraint-removed',
          path,
          evidenceLevel: 'model_inferred',
        });
      } else {
        const addedCount = [...next.values].filter(
          (entry) => !oldAdditional.values!.has(entry),
        ).length;
        if (addedCount)
          diagnostics.push({
            code: 'map-enum-expanded',
            path,
            addedCount,
            evidenceLevel: 'model_inferred',
          });
      }
    }
    for (const [name, oldChild] of oldNode.properties) {
      const newChild = newNode.properties.get(name);
      if (!newChild) continue;
      if (oldChild.kind !== newChild.kind) return false;
      if (
        oldChild.kind === 'object' &&
        newChild.kind === 'object' &&
        !compare(oldChild, newChild, [...path, name])
      )
        return false;
    }
    return diagnostics.length <= MAX_DIAGNOSTICS;
  }
  if (!compare(oldRoot, newRoot, [])) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const left = a.path.join('\u0000');
    const right = b.path.join('\u0000');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    validatorVersion: MODEL_MAP_ENUM_EXPANSION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
