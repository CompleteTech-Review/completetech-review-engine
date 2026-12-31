/** Bounded offline comparison of explicit template bindings against output object schemas. */
export const MODEL_TEMPLATE_OUTPUT_BINDING_VERSION = '1.0.0';

export interface ModelTemplateOutputBinding {
  readonly templateId: string;
  readonly input: string;
  /** Property names are segments, so a name containing a dot remains unambiguous. */
  readonly path: readonly string[];
  /** A caller-declared default makes an optional output path usable by the template. */
  readonly hasFallback: boolean;
}

export interface ModelTemplateOutputBindingSnapshot {
  readonly schema: unknown;
  readonly bindings: readonly ModelTemplateOutputBinding[];
}

export type ModelTemplateOutputBindingDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'binding-became-optional';
      readonly templateId: string;
      readonly input: string;
      readonly firstAffectedSegment: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateOutputBindingResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_OUTPUT_BINDING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateOutputBindingDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_BINDINGS = 2_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue {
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

function inconclusive(): ModelTemplateOutputBindingResult {
  return {
    validatorVersion: MODEL_TEMPLATE_OUTPUT_BINDING_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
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
    if (
      value.type === 'string' ||
      value.type === 'number' ||
      value.type === 'integer' ||
      value.type === 'boolean'
    ) {
      active.delete(value);
      return Object.keys(value).every((key) => key === 'type');
    }
    if (value.type !== 'object' || !isRecord(value.properties)) return false;
    const names = Object.keys(value.properties);
    if (names.length > MAX_WIDTH || names.some((name) => !NAME.test(name))) return false;
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) ||
        value.required.some((name) => typeof name !== 'string' || !names.includes(name)) ||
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

function pathOptional(schema: RecordValue, path: readonly string[]): string | null {
  let current: unknown = schema;
  for (const segment of path) {
    const object = resolve(schema, current);
    if (!object || !isRecord(object.properties) || !Object.hasOwn(object.properties, segment))
      return null;
    if (!Array.isArray(object.required)) return segment;
    if (!object.required.includes(segment)) return segment;
    current = object.properties[segment];
  }
  return '';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Detects required explicit inputs whose previously guaranteed schema path becomes optional. */
export function compareModelTemplateOutputBindings(
  before: ModelTemplateOutputBindingSnapshot,
  after: ModelTemplateOutputBindingSnapshot,
): ModelTemplateOutputBindingResult {
  if (
    !bounded(before) ||
    !bounded(after) ||
    !before ||
    !after ||
    !Array.isArray(before.bindings) ||
    !Array.isArray(after.bindings) ||
    before.bindings.length > MAX_BINDINGS ||
    after.bindings.length > MAX_BINDINGS ||
    !validSchema(before.schema) ||
    !validSchema(after.schema)
  )
    return inconclusive();
  const checkBindings = (items: readonly ModelTemplateOutputBinding[]) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (
        !item ||
        typeof item !== 'object' ||
        !NAME.test(item.templateId) ||
        !NAME.test(item.input) ||
        !Array.isArray(item.path) ||
        item.path.length === 0 ||
        item.path.some((part) => typeof part !== 'string' || !NAME.test(part)) ||
        typeof item.hasFallback !== 'boolean'
      )
        return false;
      const key = JSON.stringify([item.templateId, item.input]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  };
  if (!checkBindings(before.bindings) || !checkBindings(after.bindings)) return inconclusive();
  const oldByKey = new Map(
    before.bindings.map((item) => [JSON.stringify([item.templateId, item.input]), item]),
  );
  const diagnostics: ModelTemplateOutputBindingDiagnostic[] = [];
  for (const item of after.bindings) {
    if (item.hasFallback) continue;
    const previous = oldByKey.get(JSON.stringify([item.templateId, item.input]));
    if (!previous || JSON.stringify(previous.path) !== JSON.stringify(item.path)) continue;
    const oldOptional = pathOptional(before.schema, previous.path);
    const newOptional = pathOptional(after.schema, item.path);
    if (oldOptional === null || newOptional === null) return inconclusive();
    if (oldOptional === '' && newOptional !== '')
      diagnostics.push({
        code: 'binding-became-optional',
        templateId: item.templateId,
        input: item.input,
        firstAffectedSegment: newOptional,
        evidenceLevel: 'model_inferred',
      });
  }
  diagnostics.sort(
    (a, b) =>
      compareText('templateId' in a ? a.templateId : '', 'templateId' in b ? b.templateId : '') ||
      compareText('input' in a ? a.input : '', 'input' in b ? b.input : '') ||
      compareText(
        'firstAffectedSegment' in a ? a.firstAffectedSegment : '',
        'firstAffectedSegment' in b ? b.firstAffectedSegment : '',
      ),
  );
  return {
    validatorVersion: MODEL_TEMPLATE_OUTPUT_BINDING_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
