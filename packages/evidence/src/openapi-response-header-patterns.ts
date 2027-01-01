/** A narrow comparison of explicit patterns on retained inline OpenAPI 3.0 response headers. */
export const OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION = '1.0.0';
const MAX_DIAGNOSTICS = 1000;
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type HeaderPattern = { spelling: string; pattern: string | undefined };
type Operation = {
  path: string;
  method: Method;
  statuses: Map<string, Map<string, HeaderPattern>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-response-header-pattern' | 'changed-response-header-pattern';
      path: string;
      method: Method;
      status: string;
      header: string;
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

function extractHeaderPattern(value: unknown): {
  ok: boolean;
  pattern?: string;
} {
  if (
    !record(value) ||
    !only(value, [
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
    ])
  )
    return { ok: false };
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    (value.deprecated !== undefined && typeof value.deprecated !== 'boolean') ||
    (value.allowEmptyValue !== undefined && typeof value.allowEmptyValue !== 'boolean') ||
    (value.style !== undefined && typeof value.style !== 'string') ||
    (value.explode !== undefined && typeof value.explode !== 'boolean') ||
    (value.allowReserved !== undefined && typeof value.allowReserved !== 'boolean') ||
    (value.examples !== undefined && !record(value.examples)) ||
    (value.content !== undefined && !record(value.content)) ||
    (value.schema !== undefined && !record(value.schema)) ||
    (value.schema !== undefined && value.content !== undefined)
  )
    return { ok: false };

  // Content-based headers and absent schemas carry no safely comparable inline pattern.
  if (value.content !== undefined) return { ok: false };
  if (value.schema === undefined) return { ok: true };
  const schema = value.schema;
  if (!only(schema, ['type', 'pattern', 'nullable']) || schema.type !== 'string')
    return { ok: false };
  if (schema.nullable !== undefined && typeof schema.nullable !== 'boolean') return { ok: false };
  if (!Object.hasOwn(schema, 'pattern')) return { ok: true };
  if (typeof schema.pattern !== 'string' || schema.pattern.length === 0) return { ok: false };
  return { ok: true, pattern: schema.pattern };
}

function extractHeaders(value: unknown): Map<string, HeaderPattern> | null {
  const result = new Map<string, HeaderPattern>();
  const seen = new Set<string>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  for (const spelling of Object.keys(value).sort(compareStrings)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(spelling)) return null;
    const identity = spelling.toLowerCase();
    // Duplicate case-folded names are ambiguous even if only one has a pattern.
    if (seen.has(identity)) return null;
    seen.add(identity);
    const extracted = extractHeaderPattern(value[spelling]);
    if (!extracted.ok) return null;
    result.set(identity, { spelling, pattern: extracted.pattern });
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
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
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128)) ||
        !record(operation.responses)
      )
        return null;
      const statuses = new Map<string, Map<string, HeaderPattern>>();
      for (const status of Object.keys(operation.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = operation.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.content !== undefined && !record(response.content)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        const headers = extractHeaders(response.headers);
        if (!headers) return null;
        statuses.set(status, headers);
      }
      result.set(JSON.stringify([path, method]), { path, method, statuses });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION as typeof OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports pattern loss or text changes on retained, explicitly patterned response headers. */
export function compareOpenApiResponseHeaderPatterns(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION;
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
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldHeaders] of oldOperation.statuses) {
      const currentHeaders = current.statuses.get(status);
      if (!currentHeaders) continue;
      for (const [header, oldHeader] of oldHeaders) {
        if (oldHeader.pattern === undefined) continue;
        const newHeader = currentHeaders.get(header);
        if (!newHeader || newHeader.pattern === undefined) continue;
        if (oldHeader.pattern === newHeader.pattern) continue;
        if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
        diagnostics.push({
          code: 'changed-response-header-pattern',
          path: oldOperation.path,
          method: oldOperation.method,
          status,
          header,
          evidenceLevel: 'static_tool',
        });
      }
      for (const [header, oldHeader] of oldHeaders) {
        if (oldHeader.pattern === undefined) continue;
        const newHeader = currentHeaders.get(header);
        if (!newHeader || newHeader.pattern !== undefined) continue;
        if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
        diagnostics.push({
          code: 'removed-response-header-pattern',
          path: oldOperation.path,
          method: oldOperation.method,
          status,
          header,
          evidenceLevel: 'static_tool',
        });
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
        compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
