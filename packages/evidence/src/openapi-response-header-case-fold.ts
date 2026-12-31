/** Detects newly competing case variants in explicit OpenAPI response headers. */
export const OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ResponseHeaders = Map<string, Map<string, Set<string>>>;
type Operation = { path: string; method: Method; responses: ResponseHeaders };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-response-header-case-collision';
      path: string;
      method: Method;
      status: string;
      normalizedHeader: string;
      spellings: readonly [string, string];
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

function validHeader(value: unknown): boolean {
  return (
    record(value) &&
    only(value, headerAllowedKeys) &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.required === undefined || typeof value.required === 'boolean') &&
    (value.deprecated === undefined || typeof value.deprecated === 'boolean') &&
    (value.allowEmptyValue === undefined || typeof value.allowEmptyValue === 'boolean') &&
    (value.style === undefined || typeof value.style === 'string') &&
    (value.explode === undefined || typeof value.explode === 'boolean') &&
    (value.allowReserved === undefined || typeof value.allowReserved === 'boolean') &&
    (value.schema === undefined || record(value.schema)) &&
    (value.examples === undefined || record(value.examples)) &&
    (value.content === undefined || record(value.content))
  );
}

function extractResponseHeaders(value: unknown): Map<string, Set<string>> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const groups = new Map<string, Set<string>>();
  for (const name of Object.keys(value)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name) || !validHeader(value[name])) return null;
    const normalized = name.toLowerCase();
    let spellings = groups.get(normalized);
    if (!spellings) groups.set(normalized, (spellings = new Set()));
    spellings.add(name);
  }
  return groups;
}

function extractResponses(value: unknown): ResponseHeaders | null {
  if (!record(value)) return null;
  const result: ResponseHeaders = new Map();
  for (const status of Object.keys(value)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.content !== undefined && !record(response.content)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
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
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const responses = extractResponses(operation.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Compares case-collision membership on retained operations and explicit statuses. */
export function compareOpenApiResponseHeaderCaseFold(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const status of [...oldOperation.responses.keys()].sort(compareStrings)) {
      const oldHeaders = oldOperation.responses.get(status)!;
      const currentHeaders = current.responses.get(status);
      if (!currentHeaders) continue;
      for (const normalizedHeader of [...currentHeaders.keys()].sort(compareStrings)) {
        const oldSpellings = oldHeaders.get(normalizedHeader) ?? new Set<string>();
        const newSpellings = [...currentHeaders.get(normalizedHeader)!].sort(compareStrings);
        for (let i = 0; i < newSpellings.length; i++) {
          for (let j = i + 1; j < newSpellings.length; j++) {
            const first = newSpellings[i]!;
            const second = newSpellings[j]!;
            if (oldSpellings.has(first) && oldSpellings.has(second)) continue;
            diagnostics.push({
              code: 'new-response-header-case-collision',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              normalizedHeader,
              spellings: [first, second],
              evidenceLevel: 'static_tool',
            });
          }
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
        compareStrings(a.normalizedHeader, b.normalizedHeader) ||
        compareStrings(a.spellings[0], b.spellings[0]) ||
        compareStrings(a.spellings[1], b.spellings[1]),
  );
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION,
    status: 'complete',
    diagnostics,
  };
}
