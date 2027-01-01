/** Bounded offline comparison of explicit template null/fallback declarations against output leaf schemas. */
export const MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION = '1.0.0';

export type ModelTemplateFallbackMode = 'none' | 'missing_only' | 'missing_and_null';

export interface ModelTemplateNullFallbackBinding {
  readonly templateId: string;
  readonly input: string;
  /** Property names are segments, so a literal dotted key remains unambiguous. */
  readonly path: readonly string[];
  /** Declares whether the template input accepts a present null value directly. */
  readonly acceptsNull: boolean;
  /** Caller-declared fallback behavior; no engine-specific default semantics are inferred. */
  readonly fallback: ModelTemplateFallbackMode;
}

export interface ModelTemplateNullFallbackSnapshot {
  readonly schema: unknown;
  readonly bindings: readonly ModelTemplateNullFallbackBinding[];
}

export type ModelTemplateNullFallbackDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'unhandled-null-reachable';
      readonly templateId: string;
      readonly input: string;
      readonly leafSegment: string;
      readonly fallback: 'none' | 'missing_only';
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateNullFallbackResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateNullFallbackDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_BINDINGS = 2_000;
const MAX_DIAGNOSTICS = 2_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
const FALLBACK_MODES = new Set<ModelTemplateFallbackMode>([
  'none',
  'missing_only',
  'missing_and_null',
]);
const SNAPSHOT_KEYS = new Set(['schema', 'bindings']);
const BINDING_KEYS = new Set(['templateId', 'input', 'path', 'acceptsNull', 'fallback']);

type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasExactKeys(record: RecordValue, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(record);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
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

function inconclusive(): ModelTemplateNullFallbackResult {
  return {
    validatorVersion: MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function isNullableLeafType(type: unknown): boolean {
  if (type === 'null') return true;
  if (!Array.isArray(type) || type.length !== 2) return false;
  const [first, second] = type;
  return (
    (first === 'null' && typeof second === 'string' && SCALAR_TYPES.has(second)) ||
    (second === 'null' && typeof first === 'string' && SCALAR_TYPES.has(first))
  );
}

function isSupportedLeafType(type: unknown): boolean {
  return (typeof type === 'string' && SCALAR_TYPES.has(type)) || isNullableLeafType(type);
}

function validSchema(schema: unknown): schema is RecordValue {
  if (!isRecord(schema)) return false;
  const definitionBlocks: RecordValue[] = [];
  for (const defs of [schema.$defs, schema.definitions]) {
    if (defs === undefined) continue;
    if (!isRecord(defs)) return false;
    definitionBlocks.push(defs);
  }
  const allowed = new Set(['type', 'properties', 'required', '$ref']);
  const rootAllowed = new Set([...allowed, '$defs', 'definitions']);
  const active = new Set<object>();
  let nodes = 0;
  function visit(value: unknown, depth: number, isRoot = false): boolean {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH || !isRecord(value) || active.has(value))
      return false;
    active.add(value);
    const keywords = isRoot ? rootAllowed : allowed;
    if (Object.keys(value).some((key) => !keywords.has(key))) return false;
    if (value.$ref !== undefined) {
      const validRef =
        typeof value.$ref === 'string' &&
        (value.$ref.startsWith('#/$defs/') || value.$ref.startsWith('#/definitions/'));
      active.delete(value);
      return validRef && Object.keys(value).every((key) => key === '$ref');
    }
    if (isSupportedLeafType(value.type)) {
      active.delete(value);
      return Object.keys(value).every((key) => key === 'type');
    }
    if (value.type !== 'object' || !isRecord(value.properties)) return false;
    const names = Object.keys(value.properties);
    if (names.length > MAX_WIDTH || names.some((name) => !NAME.test(name))) return false;
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) ||
        value.required.some(
          (name) =>
            typeof name !== 'string' || !Object.hasOwn(value.properties as RecordValue, name),
        ) ||
        new Set(value.required).size !== value.required.length)
    )
      return false;
    for (const child of Object.values(value.properties)) if (!visit(child, depth + 1)) return false;
    active.delete(value);
    return true;
  }
  return (
    visit(schema, 0, true) &&
    definitionBlocks.every(
      (defs) => Object.keys(defs).length <= MAX_WIDTH && Object.values(defs).every(visitDef),
    )
  );
  function visitDef(definition: unknown): boolean {
    return visit(definition, 0);
  }
}

function resolve(
  schema: RecordValue,
  node: unknown,
  stack = new Set<string>(),
): RecordValue | null {
  if (!isRecord(node)) return null;
  if (node.$ref === undefined) return node;
  if (typeof node.$ref !== 'string' || stack.has(node.$ref)) return null;
  const match = /^#\/(?:\$defs|definitions)\/([^/]+)$/.exec(node.$ref);
  if (!match) return null;
  const defs = (node.$ref.startsWith('#/$defs/') ? schema.$defs : schema.definitions) as
    RecordValue | undefined;
  const name = match[1]!.replaceAll('~1', '/').replaceAll('~0', '~');
  if (!defs || !Object.hasOwn(defs, name)) return null;
  const next = new Set(stack);
  next.add(node.$ref);
  return resolve(schema, defs[name], next);
}

interface PathNullability {
  readonly allRequired: boolean;
  readonly leafNullable: boolean;
}

function inspectPathNullability(
  schema: RecordValue,
  path: readonly string[],
): PathNullability | null {
  let current: unknown = schema;
  let allRequired = true;
  for (const segment of path) {
    const object = resolve(schema, current);
    if (
      !object ||
      object.type !== 'object' ||
      !isRecord(object.properties) ||
      !Object.hasOwn(object.properties, segment)
    )
      return null;
    if (!Array.isArray(object.required) || !object.required.includes(segment)) allRequired = false;
    current = object.properties[segment];
  }
  const leaf = resolve(schema, current);
  if (!leaf || !isSupportedLeafType(leaf.type)) return null;
  return { allRequired, leafNullable: isNullableLeafType(leaf.type) };
}

function validBindings(items: unknown): items is readonly ModelTemplateNullFallbackBinding[] {
  if (!Array.isArray(items) || items.length > MAX_BINDINGS) return false;
  const seen = new Set<string>();
  for (const item of items) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, BINDING_KEYS) ||
      typeof item.templateId !== 'string' ||
      !NAME.test(item.templateId) ||
      typeof item.input !== 'string' ||
      !NAME.test(item.input) ||
      !Array.isArray(item.path) ||
      item.path.length === 0 ||
      item.path.some((part) => typeof part !== 'string' || !NAME.test(part)) ||
      typeof item.acceptsNull !== 'boolean' ||
      typeof item.fallback !== 'string' ||
      !FALLBACK_MODES.has(item.fallback as ModelTemplateFallbackMode)
    )
      return false;
    const key = JSON.stringify([item.templateId, item.input]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function isUnhandledNullReachable(
  info: PathNullability,
  binding: ModelTemplateNullFallbackBinding,
): boolean {
  return (
    info.allRequired &&
    info.leafNullable &&
    !binding.acceptsNull &&
    binding.fallback !== 'missing_and_null'
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Detects newly reachable unhandled null values on required object paths feeding
 * non-null template inputs when caller-declared defaults do not replace null.
 */
export function compareModelTemplateNullFallbackFit(
  before: ModelTemplateNullFallbackSnapshot,
  after: ModelTemplateNullFallbackSnapshot,
): ModelTemplateNullFallbackResult {
  if (
    !bounded(before) ||
    !bounded(after) ||
    !isRecord(before) ||
    !isRecord(after) ||
    !hasExactKeys(before, SNAPSHOT_KEYS) ||
    !hasExactKeys(after, SNAPSHOT_KEYS) ||
    !validSchema(before.schema) ||
    !validSchema(after.schema) ||
    !validBindings(before.bindings) ||
    !validBindings(after.bindings)
  )
    return inconclusive();

  const beforeInfo = new Map<
    string,
    { binding: ModelTemplateNullFallbackBinding; info: PathNullability }
  >();
  for (const item of before.bindings) {
    const info = inspectPathNullability(before.schema, item.path);
    if (!info) return inconclusive();
    beforeInfo.set(JSON.stringify([item.templateId, item.input]), { binding: item, info });
  }

  const diagnostics: ModelTemplateNullFallbackDiagnostic[] = [];
  for (const item of after.bindings) {
    const info = inspectPathNullability(after.schema, item.path);
    if (!info) return inconclusive();
    const previous = beforeInfo.get(JSON.stringify([item.templateId, item.input]));
    if (!previous || JSON.stringify(previous.binding.path) !== JSON.stringify(item.path)) continue;
    if (
      !isUnhandledNullReachable(previous.info, previous.binding) &&
      isUnhandledNullReachable(info, item)
    ) {
      if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
      diagnostics.push({
        code: 'unhandled-null-reachable',
        templateId: item.templateId,
        input: item.input,
        leafSegment: item.path[item.path.length - 1]!,
        fallback: item.fallback as 'none' | 'missing_only',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText('templateId' in a ? a.templateId : '', 'templateId' in b ? b.templateId : '') ||
      compareText('input' in a ? a.input : '', 'input' in b ? b.input : '') ||
      compareText('leafSegment' in a ? a.leafSegment : '', 'leafSegment' in b ? b.leafSegment : ''),
  );

  return {
    validatorVersion: MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
