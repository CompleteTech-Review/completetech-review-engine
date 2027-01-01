/** Offline OpenAPI 3.1 check for numeric response header examples crossing changed scalar bounds. */
export const OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bound = { value: number; exclusive: boolean };
type NumericSchema = {
  kind: 'numeric';
  type: 'number' | 'integer';
  minimum?: Bound;
  maximum?: Bound;
};
type HeaderSchema = NumericSchema | { kind: 'other' };
type HeaderEntry = {
  schema: HeaderSchema;
  example?: number;
  examples: Map<string, number>;
};
type ResponseHeaders = Map<string, HeaderEntry>;
type Operation = {
  path: string;
  method: Method;
  responses: Map<string, ResponseHeaders>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'response-header-example-out-of-range';
      path: string;
      method: Method;
      status: string;
      header: string;
      exampleSource: 'example' | 'examples';
      exampleName?: string;
      bound: 'minimum' | 'maximum';
      evidenceLevel: 'static_tool';
    };

const headerAllowedKeys = [
  'description',
  'required',
  'deprecated',
  'allowEmptyValue',
  'style',
  'explode',
  'allowReserved',
  'schema',
  'example',
  'examples',
  'content',
] as const;

const unsupportedSchemaKeywords = [
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  'dependentSchemas',
] as const;

const numericBoundKeywords = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
] as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Bound ignored data too and reject non-JSON graphs before interpreting the subset.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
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

function numeric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasSupportedIntegerDomain(
  type: 'number' | 'integer',
  minimum?: Bound,
  maximum?: Bound,
): boolean {
  if (type !== 'integer' || !minimum || !maximum) return true;
  let first = Math.ceil(minimum.value);
  let last = Math.floor(maximum.value);
  const adjustsFirst = minimum.exclusive && first === minimum.value;
  const adjustsLast = maximum.exclusive && last === maximum.value;
  if (adjustsFirst) first++;
  if (adjustsLast) last--;
  return (
    (!adjustsFirst || Number.isSafeInteger(first)) &&
    (!adjustsLast || Number.isSafeInteger(last)) &&
    first <= last
  );
}

function extractSchema(value: unknown): HeaderSchema | null {
  if (value === undefined) return { kind: 'other' };
  if (!record(value)) return null;
  if (Object.hasOwn(value, '$ref')) return null;
  if (unsupportedSchemaKeywords.some((key) => Object.hasOwn(value, key))) return null;
  if (value.type !== 'number' && value.type !== 'integer') {
    if (numericBoundKeywords.some((key) => Object.hasOwn(value, key))) return null;
    return { kind: 'other' };
  }
  if (!only(value, ['type', ...numericBoundKeywords])) return null;
  for (const key of numericBoundKeywords) {
    if (Object.hasOwn(value, key) && !numeric(value[key])) return null;
  }

  let minimum: Bound | undefined;
  if (numeric(value.minimum)) minimum = { value: value.minimum, exclusive: false };
  if (numeric(value.exclusiveMinimum) && (!minimum || value.exclusiveMinimum >= minimum.value)) {
    minimum = { value: value.exclusiveMinimum, exclusive: true };
  }

  let maximum: Bound | undefined;
  if (numeric(value.maximum)) maximum = { value: value.maximum, exclusive: false };
  if (numeric(value.exclusiveMaximum) && (!maximum || value.exclusiveMaximum <= maximum.value)) {
    maximum = { value: value.exclusiveMaximum, exclusive: true };
  }

  if (
    minimum &&
    maximum &&
    (minimum.value > maximum.value ||
      (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
  ) {
    return null;
  }
  if (!hasSupportedIntegerDomain(value.type, minimum, maximum)) return null;

  return {
    kind: 'numeric',
    type: value.type,
    ...(minimum ? { minimum } : {}),
    ...(maximum ? { maximum } : {}),
  };
}

function extractInlineNumericExamples(value: unknown): Map<string, number> | null {
  const examples = new Map<string, number>();
  if (value === undefined) return examples;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    // External examples and references are treated as unavailable; never resolve them.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (Object.hasOwn(entry, 'value') && numeric(entry.value)) {
      examples.set(name, entry.value);
    }
  }
  return examples;
}

function extractHeader(value: unknown): HeaderEntry | null {
  if (!record(value) || !only(value, headerAllowedKeys)) return null;
  if (Object.hasOwn(value, 'content') && value.content !== undefined) return null;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    (value.deprecated !== undefined && typeof value.deprecated !== 'boolean') ||
    (value.allowEmptyValue !== undefined && typeof value.allowEmptyValue !== 'boolean') ||
    (value.style !== undefined && typeof value.style !== 'string') ||
    (value.explode !== undefined && typeof value.explode !== 'boolean') ||
    (value.allowReserved !== undefined && typeof value.allowReserved !== 'boolean')
  ) {
    return null;
  }
  const schema = extractSchema(value.schema);
  if (!schema) return null;
  const examples = extractInlineNumericExamples(value.examples);
  if (!examples) return null;
  const hasNumericExample = Object.hasOwn(value, 'example') && numeric(value.example);
  return {
    schema,
    ...(hasNumericExample ? { example: value.example as number } : {}),
    examples,
  };
}

function extractResponseHeaders(value: unknown): ResponseHeaders | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const headers: ResponseHeaders = new Map();
  for (const name of Object.keys(value).sort(compareStrings)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const normalized = name.toLowerCase();
    // Duplicate folded header names on the same response are inconclusive.
    if (headers.has(normalized)) return null;
    const entry = extractHeader(value[name]);
    if (!entry) return null;
    headers.set(normalized, entry);
  }
  return headers;
}

function extractResponses(value: unknown): Map<string, ResponseHeaders> | null {
  if (!record(value)) return null;
  const result = new Map<string, ResponseHeaders>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.content !== undefined && !record(response.content)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return null;
    }
    const headers = extractResponseHeaders(response.headers);
    if (!headers) return null;
    result.set(status, headers);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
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
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return null;
    }
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(operation.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function sameBound(a: Bound | undefined, b: Bound | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.value === b.value && a.exclusive === b.exclusive;
}

function sameRange(a: NumericSchema, b: NumericSchema): boolean {
  return sameBound(a.minimum, b.minimum) && sameBound(a.maximum, b.maximum);
}

function violatedBound(value: number, schema: NumericSchema): 'minimum' | 'maximum' | null {
  if (schema.minimum) {
    const ok = schema.minimum.exclusive
      ? value > schema.minimum.value
      : value >= schema.minimum.value;
    if (!ok) return 'minimum';
  }
  if (schema.maximum) {
    const ok = schema.maximum.exclusive
      ? value < schema.maximum.value
      : value <= schema.maximum.value;
    if (!ok) return 'maximum';
  }
  return null;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Compares explicit numeric response header examples across changed scalar ranges in OpenAPI 3.1.x.
 * No I/O, parsing, or provenance verification is performed; diagnostics omit example and bound values.
 */
export function compareOpenApiResponseHeaderExampleRange(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const status of [...oldOperation.responses.keys()].sort(compareStrings)) {
      const oldHeaders = oldOperation.responses.get(status)!;
      const currentHeaders = currentOperation.responses.get(status);
      if (!currentHeaders) continue;
      for (const headerName of [...oldHeaders.keys()].sort(compareStrings)) {
        const oldHeader = oldHeaders.get(headerName)!;
        const currentHeader = currentHeaders.get(headerName);
        if (!currentHeader) continue;

        if (oldHeader.schema.kind === 'other' && currentHeader.schema.kind === 'other') continue;
        if (oldHeader.schema.kind !== 'numeric' || currentHeader.schema.kind !== 'numeric') {
          return inconclusive();
        }
        if (sameRange(oldHeader.schema, currentHeader.schema)) continue;

        if (oldHeader.example !== undefined && currentHeader.example !== undefined) {
          if (violatedBound(oldHeader.example, oldHeader.schema) === null) {
            const boundViolation = violatedBound(currentHeader.example, currentHeader.schema);
            if (boundViolation !== null) {
              diagnostics.push({
                code: 'response-header-example-out-of-range',
                path: oldOperation.path,
                method: oldOperation.method,
                status,
                header: headerName,
                exampleSource: 'example',
                bound: boundViolation,
                evidenceLevel: 'static_tool',
              });
            }
          }
        }

        for (const exampleName of [...oldHeader.examples.keys()].sort(compareStrings)) {
          const oldValue = oldHeader.examples.get(exampleName)!;
          const currentValue = currentHeader.examples.get(exampleName);
          if (currentValue === undefined) continue;
          if (violatedBound(oldValue, oldHeader.schema) !== null) continue;
          const boundViolation = violatedBound(currentValue, currentHeader.schema);
          if (boundViolation === null) continue;
          diagnostics.push({
            code: 'response-header-example-out-of-range',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header: headerName,
            exampleSource: 'examples',
            exampleName,
            bound: boundViolation,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' || b.code === 'inconclusive'
      ? 0
      : compareStrings(a.path, b.path) ||
        compareStrings(a.method, b.method) ||
        compareStrings(a.status, b.status) ||
        compareStrings(a.header, b.header) ||
        compareStrings(a.exampleSource, b.exampleSource) ||
        compareStrings(a.exampleName ?? '', b.exampleName ?? '') ||
        compareStrings(a.bound, b.bound),
  );

  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION,
    status: 'complete',
    diagnostics,
  };
}
