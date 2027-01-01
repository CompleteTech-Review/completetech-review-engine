/** Bounded offline detection of newly impossible required JSON keys in closed ModelGuard schemas. */
export const MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION = '1.0.0';

export type ModelRequiredKeyPatternFitReason =
  'explicit-false-property' | 'explicit-false-pattern' | 'uncovered-required-key';

export type ModelRequiredKeyPatternFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-required-key';
      readonly path: readonly string[];
      readonly key: string;
      readonly reason: ModelRequiredKeyPatternFitReason;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelRequiredKeyPatternFitResult {
  readonly validatorVersion: typeof MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelRequiredKeyPatternFitDiagnostic[];
}

type SafePattern =
  | { readonly kind: 'exact'; readonly value: string }
  | { readonly kind: 'prefix'; readonly value: string }
  | { readonly kind: 'unknown' };

interface PatternEntry {
  readonly pattern: SafePattern;
  readonly schema: SchemaNode;
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly patternProperties: readonly PatternEntry[];
  readonly required: ReadonlySet<string>;
  readonly closed: boolean;
}

interface LeafNode {
  readonly kind: 'leaf';
}

interface FalseNode {
  readonly kind: 'false';
}

type SchemaNode = ObjectNode | LeafNode | FalseNode;

type KeyEvaluation =
  | { readonly status: 'possible' }
  | { readonly status: 'inconclusive' }
  | { readonly status: 'impossible'; readonly reason: ModelRequiredKeyPatternFitReason };

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const OBJECT_KEYS = [
  'type',
  'properties',
  'patternProperties',
  'additionalProperties',
  'required',
] as const;
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const REGEX_META = new Set(['\\', '^', '$', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|']);
const ESCAPABLE_PUNCTUATION = new Set([...REGEX_META, '/', '-', ':']);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return compareStrings(a[index]!, b[index]!);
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

/**
 * Parses a safe anchored literal (`^literal$`) or prefix (`^literal`) pattern
 * using string scanning only, without constructing a RegExp.
 */
function parseSafePattern(raw: string): SafePattern {
  if (!raw.startsWith('^')) return { kind: 'unknown' };
  let literal = '';
  let exact = false;
  for (let index = 1; index < raw.length; index++) {
    const char = raw[index]!;
    if (char === '\\') {
      const next = raw[index + 1];
      if (next === undefined || !ESCAPABLE_PUNCTUATION.has(next)) return { kind: 'unknown' };
      literal += next;
      index++;
      continue;
    }
    if (char === '$' && index === raw.length - 1) {
      exact = true;
      continue;
    }
    if (REGEX_META.has(char)) return { kind: 'unknown' };
    literal += char;
  }
  return { kind: exact ? 'exact' : 'prefix', value: literal };
}

function matchSafePattern(pattern: SafePattern, key: string): 'match' | 'no-match' | 'unknown' {
  if (pattern.kind === 'unknown') return 'unknown';
  if (pattern.kind === 'exact') return key === pattern.value ? 'match' : 'no-match';
  return key.startsWith(pattern.value) ? 'match' : 'no-match';
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH) return null;
  if (value === false) return { kind: 'false' };
  if (value === true) return { kind: 'leaf' };
  if (!isPlainRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      typeof value.type === 'string' &&
      (LEAF_TYPES as readonly string[]).includes(value.type) &&
      hasOnlyKeys(value, ['type'])
    )
      return { kind: 'leaf' };
    return null;
  }
  if (!hasOnlyKeys(value, OBJECT_KEYS)) return null;
  if (
    Object.hasOwn(value, 'additionalProperties') &&
    typeof value.additionalProperties !== 'boolean'
  )
    return null;

  const properties = new Map<string, SchemaNode>();
  if (value.properties !== undefined) {
    if (!isPlainRecord(value.properties)) return null;
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      const field = extract(value.properties[name], depth + 1);
      if (!field) return null;
      properties.set(name, field);
    }
  }

  const patternProperties: PatternEntry[] = [];
  if (value.patternProperties !== undefined) {
    if (!isPlainRecord(value.patternProperties)) return null;
    for (const rawPattern of Object.keys(value.patternProperties).sort(compareStrings)) {
      const subschema = extract(value.patternProperties[rawPattern], depth + 1);
      if (!subschema) return null;
      patternProperties.push({ pattern: parseSafePattern(rawPattern), schema: subschema });
    }
  }

  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (typeof name !== 'string' || required.has(name)) return null;
      required.add(name);
    }
  }

  return {
    kind: 'object',
    properties,
    patternProperties,
    required,
    closed: value.additionalProperties === false,
  };
}

function evaluateRequiredKey(object: ObjectNode, key: string): KeyEvaluation {
  const explicit = object.properties.get(key);
  const explicitPropFalse = explicit?.kind === 'false';
  let matchedAny = false;
  let matchedFalse = false;
  let unknownNonFalse = false;
  let unknownFalse = false;

  for (const entry of object.patternProperties) {
    const match = matchSafePattern(entry.pattern, key);
    if (match === 'match') {
      matchedAny = true;
      if (entry.schema.kind === 'false') matchedFalse = true;
    } else if (match === 'unknown') {
      if (entry.schema.kind === 'false') unknownFalse = true;
      else unknownNonFalse = true;
    }
  }

  if (explicitPropFalse) return { status: 'impossible', reason: 'explicit-false-property' };
  if (matchedFalse) return { status: 'impossible', reason: 'explicit-false-pattern' };
  if (unknownFalse) return { status: 'inconclusive' };
  if (explicit !== undefined) return { status: 'possible' };
  if (!object.closed) return { status: 'possible' };
  if (matchedAny) return { status: 'possible' };
  if (unknownNonFalse) return { status: 'inconclusive' };
  return { status: 'impossible', reason: 'uncovered-required-key' };
}

function inconclusive(): ModelRequiredKeyPatternFitResult {
  return {
    validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Compares retained inline object schemas to detect newly impossible required JSON keys
 * without executing arbitrary regular expressions, sampling model output, or altering enforcement.
 */
export function compareModelRequiredKeyPatternFit(
  before: unknown,
  after: unknown,
): ModelRequiredKeyPatternFitResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelRequiredKeyPatternFitDiagnostic[] = [];
  let hasInconclusive = false;

  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const key of [...newObject.required].sort(compareStrings)) {
      const next = evaluateRequiredKey(newObject, key);
      if (next.status === 'inconclusive') {
        hasInconclusive = true;
        continue;
      }
      if (next.status !== 'impossible') continue;
      if (oldObject.required.has(key)) {
        const prev = evaluateRequiredKey(oldObject, key);
        if (prev.status === 'inconclusive') {
          hasInconclusive = true;
          continue;
        }
        if (prev.status === 'impossible') continue;
      }
      diagnostics.push({
        code: 'newly-impossible-required-key',
        path: parent,
        key,
        reason: next.reason,
        evidenceLevel: 'model_inferred',
      });
    }

    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, [...parent, name]);
      } else if (
        oldField.kind !== newField.kind &&
        oldField.kind !== 'false' &&
        newField.kind !== 'false'
      ) {
        hasInconclusive = true;
      }
    }
  }

  compare(oldRoot, newRoot, []);
  if (hasInconclusive) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return (
      comparePath(a.path, b.path) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.reason, b.reason)
    );
  });

  return {
    validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
