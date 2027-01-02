/** Offline comparison of required names against finite ModelGuard propertyNames domains. */
export const MODEL_OUTPUT_REQUIRED_NAME_FIT_VERSION = '1.0.0';

export type ModelOutputRequiredNameFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-required-name';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputRequiredNameFitResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_REQUIRED_NAME_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputRequiredNameFitDiagnostic[];
}

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'];
const OBJECT_KEYS = [
  'type',
  'properties',
  'required',
  'propertyNames',
  'minProperties',
  'additionalProperties',
];
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;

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
    if (array && Object.getPrototypeOf(node) !== Array.prototype) return false;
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

interface ObjectNode {
  readonly properties: ReadonlyMap<string, ObjectNode | 'primitive'>;
  readonly required: ReadonlySet<string>;
  readonly allowed: ReadonlySet<string> | undefined;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseObject(value: unknown): ObjectNode | null {
  if (
    !isPlainRecord(value) ||
    value.type !== 'object' ||
    !hasOnlyKeys(value, OBJECT_KEYS) ||
    !isPlainRecord(value.properties) ||
    (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') ||
    (value.minProperties !== undefined &&
      (typeof value.minProperties !== 'number' ||
        !Number.isSafeInteger(value.minProperties) ||
        value.minProperties < 0))
  )
    return null;

  let allowed: Set<string> | undefined;
  const names = value.propertyNames;
  if (names !== undefined) {
    if (
      !isPlainRecord(names) ||
      !hasOnlyKeys(names, ['type', 'enum']) ||
      (names.type !== undefined && names.type !== 'string')
    )
      return null;
    if (names.enum !== undefined) {
      if (!strings(names.enum) || names.enum.length === 0) return null;
      allowed = new Set(names.enum);
    }
  }

  const properties = new Map<string, ObjectNode | 'primitive'>();
  // Sorted depth-first traversal orders full paths by literal UTF-16 segments.
  for (const name of Object.keys(value.properties).sort()) {
    const field = value.properties[name];
    if (name.length === 0 || name.length > 128 || !isPlainRecord(field)) return null;
    if (field.type === 'object') {
      const nested = parseObject(field);
      if (!nested) return null;
      properties.set(name, nested);
    } else {
      if (
        !hasOnlyKeys(field, ['type']) ||
        typeof field.type !== 'string' ||
        !PRIMITIVE_TYPES.includes(field.type)
      )
        return null;
      properties.set(name, 'primitive');
    }
  }

  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!strings(value.required)) return null;
    for (const name of value.required) {
      if (!properties.has(name) || required.has(name)) return null;
      required.add(name);
    }
  }
  return { properties, required, allowed };
}

function inconclusive(): ModelOutputRequiredNameFitResult {
  return {
    validatorVersion: MODEL_OUTPUT_REQUIRED_NAME_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

export function compareModelOutputRequiredNameFit(
  before: unknown,
  after: unknown,
): ModelOutputRequiredNameFitResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = parseObject(before);
  const newRoot = parseObject(after);
  if (!oldRoot || !newRoot) return inconclusive();

  const diagnostics: ModelOutputRequiredNameFitDiagnostic[] = [];
  function compare(
    previous: ObjectNode,
    next: ObjectNode,
    path: readonly string[],
    wasMandatory: boolean,
    isMandatory: boolean,
  ): boolean {
    for (const [name, field] of next.properties) {
      const oldField = previous.properties.get(name);
      const wasRequired = wasMandatory && previous.required.has(name);
      const locallyRequired = next.required.has(name);
      const isRequired = isMandatory && locallyRequired;
      if (next.allowed && !next.allowed.has(name)) {
        // An excluded optional object or a contradiction under an optional
        // ancestor cannot establish a mandatory output conflict.
        if (!isRequired && (locallyRequired || field !== 'primitive')) return false;
        const alreadyForbidden = wasRequired && previous.allowed?.has(name) === false;
        if (isRequired && !alreadyForbidden) {
          diagnostics.push({
            code: 'newly-impossible-required-name',
            path: [...path, name],
            evidenceLevel: 'model_inferred',
          });
        }
      }

      if (oldField === undefined) continue;
      if (oldField === 'primitive' || field === 'primitive') {
        if (oldField !== field) return false;
      } else if (!compare(oldField, field, [...path, name], wasRequired, isRequired)) {
        return false;
      }
    }
    return true;
  }

  if (!compare(oldRoot, newRoot, [], true, true)) return inconclusive();
  return {
    validatorVersion: MODEL_OUTPUT_REQUIRED_NAME_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
