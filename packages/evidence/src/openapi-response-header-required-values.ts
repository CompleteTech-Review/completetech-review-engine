/** Compare retained required response header enums with explicit consumer contracts. */
export const OPENAPI_RESPONSE_HEADER_REQUIRED_VALUES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
export type OpenApiResponseHeaderConsumerExpectation = {
  path: string;
  method: Method;
  status: string;
  header: string;
  allowedValues: readonly string[];
};
type Header = { required: boolean; values: readonly string[] | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'unsupported-required-response-header-values';
      path: string;
      method: Method;
      status: string;
      header: string;
      preExistingValues: readonly string[];
      newlyUnsupportedValues: readonly string[];
      evidenceLevel: 'static_tool';
    };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function record(v: unknown): v is Record<string, unknown> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
  );
}
function bound(root: unknown): void {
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
    for (const k of keys) {
      if (k.length > 512) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[k], depth + 1);
    }
    active.delete(v);
  }
  visit(root, 0);
}
function only(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).every((k) => keys.includes(k));
}
const headerKeys = [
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
function enumValues(v: unknown): readonly string[] | null {
  if (v === undefined) return null;
  if (
    !record(v) ||
    !only(v, [
      'type',
      'enum',
      'format',
      'nullable',
      'default',
      'description',
      'example',
      'deprecated',
      'readOnly',
      'writeOnly',
      'title',
      'minLength',
      'maxLength',
      'pattern',
    ])
  )
    return null;
  if (
    v.type !== 'string' ||
    !Array.isArray(v.enum) ||
    v.enum.length === 0 ||
    v.enum.some((x) => typeof x !== 'string')
  )
    return null;
  const values = v.enum as string[];
  if (new Set(values).size !== values.length) return null;
  return [...values].sort(cmp);
}
function document(
  v: unknown,
): Map<string, { path: string; method: Method; headers: Map<string, Map<string, Header>> }> | null {
  if (
    !record(v) ||
    !only(v, ['openapi', 'info', 'paths']) ||
    typeof v.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(v.openapi) ||
    !record(v.paths) ||
    (v.info !== undefined && !record(v.info))
  )
    return null;
  const out = new Map();
  for (const path of Object.keys(v.paths).sort(cmp)) {
    const item = v.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, Map<string, Header>>();
      for (const status of Object.keys(op.responses).sort(cmp)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        if (response.headers === undefined) {
          responses.set(status, new Map());
          continue;
        }
        if (!record(response.headers)) return null;
        const headers = new Map<string, Header>();
        for (const name of Object.keys(response.headers)) {
          const h = response.headers[name];
          const key = name.toLowerCase();
          if (
            !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name) ||
            headers.has(key) ||
            !record(h) ||
            !only(h, headerKeys) ||
            (h.required !== undefined && typeof h.required !== 'boolean')
          )
            return null;
          headers.set(key, { required: h.required === true, values: enumValues(h.schema) });
        }
        responses.set(status, headers);
      }
      out.set(JSON.stringify([path, method]), { path, method, headers: responses });
    }
  }
  return out;
}
function expectationsValid(xs: readonly OpenApiResponseHeaderConsumerExpectation[]): boolean {
  if (!Array.isArray(xs) || xs.length > 1000) return false;
  const seen = new Set<string>();
  for (const x of xs) {
    if (
      !record(x) ||
      !only(x, ['path', 'method', 'status', 'header', 'allowedValues']) ||
      typeof x.path !== 'string' ||
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(x.path) ||
      !methods.includes(x.method as Method) ||
      typeof x.status !== 'string' ||
      !/^[1-5][0-9]{2}$/.test(x.status) ||
      typeof x.header !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(x.header) ||
      !Array.isArray(x.allowedValues) ||
      x.allowedValues.length === 0 ||
      x.allowedValues.some((v) => typeof v !== 'string') ||
      new Set(x.allowedValues).size !== x.allowedValues.length
    )
      return false;
    const key = JSON.stringify([x.path, x.method, x.status, x.header.toLowerCase()]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}
/** Complete results cover only explicit consumer expectations and inline finite string enums. */
export function compareOpenApiResponseHeaderRequiredValues(
  before: unknown,
  after: unknown,
  expectations: readonly OpenApiResponseHeaderConsumerExpectation[],
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_REQUIRED_VALUES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  bound(expectations);
  const oldDoc = document(before);
  const newDoc = document(after);
  const inconclusive: {
    validatorVersion: typeof OPENAPI_RESPONSE_HEADER_REQUIRED_VALUES_VERSION;
    status: 'inconclusive';
    diagnostics: readonly Diagnostic[];
  } = {
    validatorVersion: OPENAPI_RESPONSE_HEADER_REQUIRED_VALUES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
  if (!oldDoc || !newDoc || !expectationsValid(expectations)) return inconclusive;
  const diagnostics: Diagnostic[] = [];
  const sorted = [...expectations].sort(
    (a, b) =>
      cmp(a.path, b.path) ||
      cmp(a.method, b.method) ||
      cmp(a.status, b.status) ||
      cmp(a.header.toLowerCase(), b.header.toLowerCase()),
  );
  for (const expected of sorted) {
    const key = JSON.stringify([expected.path, expected.method]);
    const old = oldDoc.get(key)?.headers.get(expected.status)?.get(expected.header.toLowerCase());
    const next = newDoc.get(key)?.headers.get(expected.status)?.get(expected.header.toLowerCase());
    // Only retained required headers with finite schemas have a comparable value set.
    if (!old?.required || !next?.required || !old.values || !next.values) continue;
    const accepted = new Set(expected.allowedValues);
    const prior = old.values.filter((v) => !accepted.has(v));
    const beforeSet = new Set(old.values);
    const added = next.values.filter((v) => !accepted.has(v) && !beforeSet.has(v));
    if (prior.length || added.length)
      diagnostics.push({
        code: 'unsupported-required-response-header-values',
        path: expected.path,
        method: expected.method,
        status: expected.status,
        header: expected.header.toLowerCase(),
        preExistingValues: prior,
        newlyUnsupportedValues: added,
        evidenceLevel: 'static_tool',
      });
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_REQUIRED_VALUES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
