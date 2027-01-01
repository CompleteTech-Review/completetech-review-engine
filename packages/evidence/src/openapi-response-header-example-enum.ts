/**
 * A narrow offline check of retained OpenAPI response header examples against declared scalar
 * header schema enums; performs no parsing, reference resolution, network I/O, or provenance check.
 */
export const OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const scalarTypes = ['string', 'integer', 'number', 'boolean', 'null'] as const;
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

type Method = (typeof methods)[number];
type ScalarType = (typeof scalarTypes)[number];

type HeaderSchema =
  | { kind: 'enum'; type: ScalarType; values: Set<string> }
  | { kind: 'scalar'; type: ScalarType }
  | { kind: 'none' }
  | { kind: 'other' };

type HeaderEntry = {
  schema: HeaderSchema;
  hasExample: boolean;
  example: unknown;
  examples: Map<string, unknown>;
};

type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, Map<string, HeaderEntry>>;
};

export type OpenApiResponseHeaderExampleEnumDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-response-header-example-enum';
      path: string;
      method: Method;
      status: string;
      header: string;
      exampleLocation: 'example';
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'invalid-response-header-example-enum';
      path: string;
      method: Method;
      status: string;
      header: string;
      exampleLocation: 'examples';
      exampleName: string;
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseHeaderExampleEnumResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiResponseHeaderExampleEnumDiagnostic[];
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

function isScalarType(value: unknown): value is ScalarType {
  return typeof value === 'string' && (scalarTypes as readonly string[]).includes(value);
}

function matchesScalarType(value: unknown, type: ScalarType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

function scalarKey(value: unknown): string | null {
  if (typeof value === 'string') return `string:${value}`;
  if (typeof value === 'boolean') return `boolean:${String(value)}`;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `number:${Object.is(value, -0) ? '0' : String(value)}`;
  }
  if (value === null) return 'null:null';
  return null;
}

function conformsToEnum(
  value: unknown,
  schema: { type: ScalarType; values: Set<string> },
): boolean {
  if (!matchesScalarType(value, schema.type)) return false;
  const key = scalarKey(value);
  return key !== null && schema.values.has(key);
}

function hasCompositionOrRef(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, '$dynamicRef') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  );
}

function containsRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => containsRef(item));
  if (!record(value)) return false;
  if (Object.hasOwn(value, '$ref') || Object.hasOwn(value, '$dynamicRef')) return true;
  return Object.keys(value).some((key) => containsRef(value[key]));
}

function extractHeaderSchema(value: unknown): HeaderSchema | null {
  if (value === undefined) return { kind: 'none' };
  if (!record(value) || hasCompositionOrRef(value) || containsRef(value)) return null;
  if (!Object.hasOwn(value, 'enum')) {
    if (only(value, ['type']) && isScalarType(value.type)) {
      return { kind: 'scalar', type: value.type };
    }
    return { kind: 'other' };
  }
  if (!only(value, ['type', 'enum']) || !isScalarType(value.type)) return null;
  if (!Array.isArray(value.enum) || value.enum.length === 0) return null;
  const seen = new Set<string>();
  for (const item of value.enum) {
    if (!matchesScalarType(item, value.type)) return null;
    const key = scalarKey(item);
    if (key === null || seen.has(key)) return null;
    seen.add(key);
  }
  return { kind: 'enum', type: value.type, values: seen };
}

function extractHeaderExamples(
  header: Record<string, unknown>,
): { hasExample: boolean; example: unknown; examples: Map<string, unknown> } | null {
  const hasExample = Object.hasOwn(header, 'example');
  const hasExamples = Object.hasOwn(header, 'examples');
  if (hasExample && hasExamples) return null;
  if (hasExample) {
    return { hasExample: true, example: header.example, examples: new Map() };
  }
  const examples = new Map<string, unknown>();
  if (!hasExamples) {
    return { hasExample: false, example: undefined, examples };
  }
  if (!record(header.examples)) return null;
  for (const name of Object.keys(header.examples).sort(compareStrings)) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name)) return null;
    const entry = header.examples[name];
    if (!record(entry)) return null;
    // Unresolved references and external URLs are unsupported; never resolve or fetch them.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) return null;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (Object.hasOwn(entry, 'value')) {
      examples.set(name, entry.value);
    }
  }
  return { hasExample: false, example: undefined, examples };
}

function extractResponseHeaders(value: unknown): Map<string, HeaderEntry> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const headers = new Map<string, HeaderEntry>();
  for (const name of Object.keys(value)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const normalized = name.toLowerCase();
    // Duplicate case-folded headers on the same response are ambiguous.
    if (headers.has(normalized)) return null;
    const declaration = value[name];
    if (
      !record(declaration) ||
      !only(declaration, headerAllowedKeys) ||
      (declaration.description !== undefined && typeof declaration.description !== 'string') ||
      (declaration.required !== undefined && typeof declaration.required !== 'boolean') ||
      (declaration.deprecated !== undefined && typeof declaration.deprecated !== 'boolean') ||
      (declaration.allowEmptyValue !== undefined &&
        typeof declaration.allowEmptyValue !== 'boolean') ||
      (declaration.style !== undefined && declaration.style !== 'simple') ||
      (declaration.explode !== undefined && typeof declaration.explode !== 'boolean') ||
      (declaration.allowReserved !== undefined && typeof declaration.allowReserved !== 'boolean')
    ) {
      return null;
    }
    // Content-based header serialization is outside this comparator's supported subset.
    if (Object.hasOwn(declaration, 'content')) return null;
    const schema = extractHeaderSchema(declaration.schema);
    if (!schema) return null;
    const extractedExamples = extractHeaderExamples(declaration);
    if (!extractedExamples) return null;
    headers.set(normalized, {
      schema,
      hasExample: extractedExamples.hasExample,
      example: extractedExamples.example,
      examples: extractedExamples.examples,
    });
  }
  return headers;
}

function extractResponses(value: unknown): Map<string, Map<string, HeaderEntry>> | null {
  if (!record(value)) return null;
  const result = new Map<string, Map<string, HeaderEntry>>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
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

function extract(value: unknown): Map<string, OperationResponses> | null {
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
  const result = new Map<string, OperationResponses>();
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function wasPreviouslyValid(value: unknown, oldSchema: HeaderSchema): boolean | 'inconclusive' {
  switch (oldSchema.kind) {
    case 'enum':
      return conformsToEnum(value, oldSchema);
    case 'scalar':
      return matchesScalarType(value, oldSchema.type);
    case 'none':
      return scalarKey(value) !== null;
    case 'other':
      return 'inconclusive';
  }
}

function inconclusive(): OpenApiResponseHeaderExampleEnumResult {
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained scalar response header examples remain consistent with the updated
 * header schema enum across retained operations, explicit statuses, and case-folded headers.
 * Caller-decoded inputs must already satisfy repository provenance requirements before attributing
 * `static_tool` evidence downstream; this helper performs no I/O, parsing, or HTTP requests.
 */
export function compareOpenApiResponseHeaderExampleEnum(
  before: unknown,
  after: unknown,
): OpenApiResponseHeaderExampleEnumResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: OpenApiResponseHeaderExampleEnumDiagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldHeaders] of oldOperation.responses) {
      const currentHeaders = currentOperation.responses.get(status);
      if (!currentHeaders) continue;
      for (const header of [...oldHeaders.keys()].sort(compareStrings)) {
        const oldHeader = oldHeaders.get(header)!;
        const currentHeader = currentHeaders.get(header);
        if (!currentHeader || currentHeader.schema.kind !== 'enum') continue;

        if (oldHeader.hasExample && currentHeader.hasExample) {
          if (!conformsToEnum(currentHeader.example, currentHeader.schema)) {
            const previouslyValid = wasPreviouslyValid(oldHeader.example, oldHeader.schema);
            if (previouslyValid === 'inconclusive') return inconclusive();
            if (previouslyValid) {
              diagnostics.push({
                code: 'invalid-response-header-example-enum',
                path: oldOperation.path,
                method: oldOperation.method,
                status,
                header,
                exampleLocation: 'example',
                evidenceLevel: 'static_tool',
              });
            }
          }
        }

        for (const [exampleName, oldValue] of oldHeader.examples) {
          if (!currentHeader.examples.has(exampleName)) continue;
          const currentValue = currentHeader.examples.get(exampleName);
          if (conformsToEnum(currentValue, currentHeader.schema)) continue;
          const previouslyValid = wasPreviouslyValid(oldValue, oldHeader.schema);
          if (previouslyValid === 'inconclusive') return inconclusive();
          if (previouslyValid) {
            diagnostics.push({
              code: 'invalid-response-header-example-enum',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              header,
              exampleLocation: 'examples',
              exampleName,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }

  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.status, b.status) ||
      compareStrings(a.header, b.header) ||
      compareStrings(a.exampleLocation, b.exampleLocation) ||
      compareStrings(
        a.exampleLocation === 'examples' ? a.exampleName : '',
        b.exampleLocation === 'examples' ? b.exampleName : '',
      )
    );
  });

  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
    status: 'complete',
    diagnostics,
  };
}
