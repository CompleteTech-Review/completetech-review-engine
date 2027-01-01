/** Bounded offline comparison of decoded ModelGuard dependentSchemas constraints. */
export const MODEL_OUTPUT_DEPENDENCY_SCHEMAS_VERSION = '1.0.0';

export type ModelOutputDependencySchemasDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-trigger-constraint';
      readonly trigger: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-dependent-requirement' | 'became-unconditional';
      readonly trigger: string;
      readonly dependent: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputDependencySchemasResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_DEPENDENCY_SCHEMAS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputDependencySchemasDiagnostic[];
}

interface ExtractedSchema {
  readonly properties: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
  readonly dependencies: ReadonlyMap<string, ReadonlySet<string>>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const ROOT_KEYS = ['type', 'properties', 'required', 'dependentSchemas'] as const;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function requiredList(value: unknown, properties: ReadonlySet<string>): ReadonlySet<string> | null {
  if (!Array.isArray(value)) return null;
  const required = new Set<string>();
  for (const name of value) {
    if (
      typeof name !== 'string' ||
      !PROPERTY_NAME_PATTERN.test(name) ||
      !properties.has(name) ||
      required.has(name)
    )
      return null;
    required.add(name);
  }
  return required;
}

function extract(value: unknown): ExtractedSchema | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ROOT_KEYS) ||
    value.type !== 'object' ||
    !isPlainRecord(value.properties) ||
    !isPlainRecord(value.dependentSchemas)
  )
    return null;

  const properties = new Set(Object.keys(value.properties));
  if ([...properties].some((name) => !PROPERTY_NAME_PATTERN.test(name))) return null;
  const required =
    value.required === undefined ? new Set<string>() : requiredList(value.required, properties);
  if (!required) return null;

  const dependencies = new Map<string, ReadonlySet<string>>();
  for (const trigger of Object.keys(value.dependentSchemas).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(trigger) || !properties.has(trigger)) return null;
    const dependency = value.dependentSchemas[trigger];
    if (!isPlainRecord(dependency) || !hasOnlyKeys(dependency, ['required'])) return null;
    const names = requiredList(dependency.required, properties);
    if (!names) return null;
    dependencies.set(trigger, names);
  }
  return { properties, required, dependencies };
}

function inconclusive(): ModelOutputDependencySchemasResult {
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENCY_SCHEMAS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares required-property obligations activated by retained trigger properties. */
export function compareModelOutputDependencySchemas(
  before: unknown,
  after: unknown,
): ModelOutputDependencySchemasResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldSchema = extract(before);
  const newSchema = extract(after);
  if (!oldSchema || !newSchema) return inconclusive();

  const diagnostics: ModelOutputDependencySchemasDiagnostic[] = [];
  for (const [trigger, oldDependents] of oldSchema.dependencies) {
    const newDependents = newSchema.dependencies.get(trigger);
    if (!newDependents) {
      diagnostics.push({
        code: 'removed-trigger-constraint',
        trigger,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const dependent of [...oldDependents].sort(compareStrings)) {
      if (newSchema.required.has(dependent)) {
        diagnostics.push({
          code: 'became-unconditional',
          trigger,
          dependent,
          evidenceLevel: 'model_inferred',
        });
      } else if (!newDependents.has(dependent)) {
        diagnostics.push({
          code: 'removed-dependent-requirement',
          trigger,
          dependent,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (!('trigger' in a)) return -1;
    if (!('trigger' in b)) return 1;
    return (
      compareStrings(a.trigger, b.trigger) ||
      (('dependent' in a ? a.dependent : '') < ('dependent' in b ? b.dependent : '')
        ? -1
        : ('dependent' in a ? a.dependent : '') > ('dependent' in b ? b.dependent : '')
          ? 1
          : compareStrings(a.code, b.code))
    );
  });
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENCY_SCHEMAS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
