/** Bounded offline comparison of string item patterns in ModelGuard output arrays. */
export const MODEL_OUTPUT_STRING_ARRAY_PATTERN_VERSION = '1.0.0';

export type ModelOutputStringArrayPatternDiagnostic =
  | {
      readonly code: 'removed-pattern' | 'added-pattern' | 'replaced-pattern';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputStringArrayPatternResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_STRING_ARRAY_PATTERN_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputStringArrayPatternDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type Node =
  | { readonly kind: 'object'; readonly properties: ReadonlyMap<string, Node> }
  | { readonly kind: 'array'; readonly itemType: string; readonly pattern?: string }
  | { readonly kind: 'primitive' };

function isRecord(value: unknown): value is Record<string, unknown> {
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

function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function parse(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, ['type', 'properties', 'required']) || !isRecord(value.properties))
      return null;
    const properties = new Map<string, Node>();
    for (const name of Object.keys(value.properties).sort()) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = parse(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const seen = new Set<string>();
      for (const name of value.required) {
        if (typeof name !== 'string' || !properties.has(name) || seen.has(name)) return null;
        seen.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (value.type === 'array') {
    if (!hasOnlyKeys(value, ['type', 'items', 'minItems', 'maxItems'])) return null;
    for (const limit of ['minItems', 'maxItems']) {
      if (
        value[limit] !== undefined &&
        (!Number.isSafeInteger(value[limit]) || (value[limit] as number) < 0)
      )
        return null;
    }
    if (
      value.minItems !== undefined &&
      value.maxItems !== undefined &&
      (value.minItems as number) > (value.maxItems as number)
    )
      return null;
    if (!isRecord(value.items)) return null;
    if (value.items.type === 'string') {
      if (
        !hasOnlyKeys(value.items, ['type', 'pattern']) ||
        (value.items.pattern !== undefined && typeof value.items.pattern !== 'string')
      )
        return null;
      return value.items.pattern === undefined
        ? { kind: 'array', itemType: 'string' }
        : { kind: 'array', itemType: 'string', pattern: value.items.pattern };
    }
    if (
      typeof value.items.type !== 'string' ||
      !(PRIMITIVE_TYPES as readonly string[]).includes(value.items.type) ||
      !hasOnlyKeys(value.items, ['type'])
    )
      return null;
    return { kind: 'array', itemType: value.items.type };
  }
  if (
    !hasOnlyKeys(value, ['type']) ||
    typeof value.type !== 'string' ||
    !(PRIMITIVE_TYPES as readonly string[]).includes(value.type)
  )
    return null;
  return { kind: 'primitive' };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return a.length - b.length;
}

function inconclusive(): ModelOutputStringArrayPatternResult {
  return {
    validatorVersion: MODEL_OUTPUT_STRING_ARRAY_PATTERN_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Reports explicit pattern changes on retained inline string-item arrays. */
export function compareModelOutputStringArrayPatterns(
  before: unknown,
  after: unknown,
): ModelOutputStringArrayPatternResult {
  if (!bounded(before) || !bounded(after)) throw new Error('invalid or oversized input');
  const oldRoot = parse(before);
  const newRoot = parse(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelOutputStringArrayPatternDiagnostic[] = [];
  let incompatible = false;
  function walk(oldNode: Node, newNode: Node, path: readonly string[]): void {
    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldChild] of oldNode.properties) {
        const newChild = newNode.properties.get(name);
        if (newChild) walk(oldChild, newChild, [...path, name]);
        else continue;
      }
    } else if (oldNode.kind === 'array' && newNode.kind === 'array') {
      if (oldNode.itemType !== newNode.itemType) {
        incompatible = true;
        return;
      }
      const oldPattern = oldNode.pattern;
      const newPattern = newNode.pattern;
      if (oldPattern !== newPattern) {
        const code =
          oldPattern === undefined
            ? 'added-pattern'
            : newPattern === undefined
              ? 'removed-pattern'
              : 'replaced-pattern';
        diagnostics.push({ code, path, evidenceLevel: 'model_inferred' });
      }
    } else if (oldNode.kind !== newNode.kind) incompatible = true;
  }
  walk(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a) ? -1 : !('path' in b) ? 1 : comparePath(a.path, b.path),
  );
  return {
    validatorVersion: MODEL_OUTPUT_STRING_ARRAY_PATTERN_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
