/** A narrow offline comparison of named inline examples on retained array query parameters against effective minItems and maxItems. */
export const OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const scalarSchemaTypes = new Set(['string', 'integer', 'number', 'boolean', 'object', 'null']);
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type ArrayBounds = { minItems: number; maxItems: number | null };
type ParameterSchema = { kind: 'array'; bounds: ArrayBounds } | { kind: 'other' };
type Parameter = {
  name: string;
  in: Location;
  schema: ParameterSchema | null;
  examples: Map<string, readonly unknown[]> | null;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type ViolationReason = 'below-min-items' | 'above-max-items';
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-example-out-of-bounds';
      path: string;
      method: Method;
      parameter: { name: string; in: 'query' };
      exampleName: string;
      reason: ViolationReason;
      actualLength: number;
      before: ArrayBounds;
      after: ArrayBounds;
      evidenceLevel: 'static_tool';
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function hasCompositionOrRef(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    const left = Object.is(a, -0) ? 0 : a;
    const right = Object.is(b, -0) ? 0 : b;
    return Object.is(left, right);
  }
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (record(a) && record(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function parseNonNegativeSafeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return Object.is(value, -0) ? 0 : value;
}

function extractParameterSchema(value: unknown): ParameterSchema | null {
  if (!record(value) || hasCompositionOrRef(value)) return null;
  if (value.type !== 'array') {
    if (typeof value.type === 'string' && scalarSchemaTypes.has(value.type)) {
      return { kind: 'other' };
    }
    return null;
  }
  if (
    !only(value, ['type', 'items', 'minItems', 'maxItems', 'uniqueItems', 'description']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean')
  ) {
    return null;
  }
  if (value.items !== undefined) {
    if (!record(value.items) || hasCompositionOrRef(value.items)) return null;
  }
  const minItems = value.minItems === undefined ? 0 : parseNonNegativeSafeInteger(value.minItems);
  if (minItems === null) return null;
  const maxItems =
    value.maxItems === undefined ? null : parseNonNegativeSafeInteger(value.maxItems);
  if (value.maxItems !== undefined && maxItems === null) return null;
  if (maxItems !== null && minItems > maxItems) return null;
  return { kind: 'array', bounds: { minItems, maxItems } };
}

function extractInlineExamples(value: unknown): Map<string, readonly unknown[]> | null {
  const examples = new Map<string, readonly unknown[]>();
  if (value === undefined) return examples;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    // External examples and references are declined rather than resolved or guessed.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) return null;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (!Object.hasOwn(entry, 'value')) return null;
    // Do not infer serialized wire values from non-array examples.
    if (!Array.isArray(entry.value)) return null;
    examples.set(name, entry.value);
  }
  return examples;
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, [
        'name',
        'in',
        'required',
        'description',
        'style',
        'explode',
        'schema',
        'examples',
      ]) ||
      (p.description !== undefined && typeof p.description !== 'string') ||
      (p.style !== undefined && typeof p.style !== 'string') ||
      (p.explode !== undefined && typeof p.explode !== 'boolean') ||
      (p.schema !== undefined && !record(p.schema)) ||
      (p.examples !== undefined && !record(p.examples)) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    ) {
      return null;
    }
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    let schema: ParameterSchema | null = null;
    let examples: Map<string, readonly unknown[]> | null = null;
    if (p.in === 'query') {
      schema = extractParameterSchema(p.schema);
      if (!schema) return null;
      if (schema.kind === 'array') {
        examples = extractInlineExamples(p.examples);
        if (!examples) return null;
      }
    }
    const item: Parameter = {
      name: p.name,
      in: p.in as Location,
      schema,
      examples,
    };
    const key = JSON.stringify([item.in, nameKey]);
    if (result.has(key)) return null;
    result.set(key, item);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    ) {
      return null;
    }
    const inherited = parameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.requestBody !== undefined && !record(op.requestBody)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Compares named inline examples on retained array query parameters against effective
 * minItems and maxItems after resolving path-level inheritance and operation overrides.
 */
export function compareOpenApiParameterExampleArraySize(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    const sortedParameters = [...oldOperation.parameters].sort(([a], [b]) => compareStrings(a, b));
    for (const [paramKey, oldParameter] of sortedParameters) {
      const currentParameter = currentOperation.parameters.get(paramKey);
      if (!currentParameter) continue;
      if (oldParameter.in !== 'query' || currentParameter.in !== 'query') continue;
      if (oldParameter.schema?.kind !== 'array' || currentParameter.schema?.kind !== 'array')
        continue;
      if (!oldParameter.examples || !currentParameter.examples) return inconclusive();
      const oldBounds = oldParameter.schema.bounds;
      const newBounds = currentParameter.schema.bounds;
      for (const [exampleName, oldValue] of oldParameter.examples) {
        const currentValue = currentParameter.examples.get(exampleName);
        if (!currentValue) continue;
        if (!deepEqual(oldValue, currentValue)) continue;
        const length = oldValue.length;
        const fitBefore =
          length >= oldBounds.minItems &&
          (oldBounds.maxItems === null || length <= oldBounds.maxItems);
        if (!fitBefore) continue;
        let reason: ViolationReason | null = null;
        if (newBounds.minItems > oldBounds.minItems && length < newBounds.minItems) {
          reason = 'below-min-items';
        } else if (
          newBounds.maxItems !== null &&
          (oldBounds.maxItems === null || newBounds.maxItems < oldBounds.maxItems) &&
          length > newBounds.maxItems
        ) {
          reason = 'above-max-items';
        }
        if (reason !== null) {
          diagnostics.push({
            code: 'parameter-example-out-of-bounds',
            path: currentOperation.path,
            method: currentOperation.method,
            parameter: { name: currentParameter.name, in: 'query' },
            exampleName,
            reason,
            actualLength: length,
            before: { ...oldBounds },
            after: { ...newBounds },
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
    status: 'complete',
    diagnostics,
  };
}
