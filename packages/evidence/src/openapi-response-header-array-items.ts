/** Offline comparison of item enums on inline, simple OpenAPI response headers. */
export const OPENAPI_RESPONSE_HEADER_ARRAY_ITEMS_VERSION = '1.0.0';
const maxDiagnostics = 200;
const maxAddedValues = 100;
const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'] as const;
type Method = (typeof methods)[number];
type Fields = Record<string, unknown>;
type Identity = { path: string; method: Method; status: string; header: string };
type Header = { kind: 'scalar' } | { kind: 'array'; explode: boolean; values: Set<string> | null };
type Response = Omit<Identity, 'header'> & { headers: Map<string, Header> };
type Finding = Identity & { beforeCount: number; evidenceLevel: 'static_tool' } & (
    | { code: 'removed-response-header-array-item-enum' }
    | {
        code: 'expanded-response-header-array-item-enum';
        afterCount: number;
        addedCount: number;
        addedValues: readonly string[];
        valuesTruncated?: true;
      }
  );
type Result = { validatorVersion: typeof OPENAPI_RESPONSE_HEADER_ARRAY_ITEMS_VERSION } & (
  | { status: 'inconclusive'; diagnostics: readonly [{ code: 'inconclusive' }] }
  | { status: 'complete'; diagnostics: readonly Finding[]; truncated?: true }
);

function record(value: unknown): value is Fields {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Check the entire decoded graph, including examples and otherwise ignored bodies.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function invalid(): never {
    throw new Error('invalid or oversized input');
  }
  function visit(node: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) invalid();
    if (typeof node === 'string') {
      if (node.length > 512) invalid();
      return;
    }
    if (node === null || typeof node === 'boolean' || Number.isFinite(node)) return;
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) invalid();
    const array = Array.isArray(node);
    if (array && node.length > 1000) invalid();
    active.add(node);
    const keys = Reflect.ownKeys(node);
    // A dense array has one own key per index plus its built-in length.
    if (array ? keys.length !== node.length + 1 : keys.length > 1000) invalid();
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > 512 || (array && key !== String(index)))
        invalid();
      const field = Object.getOwnPropertyDescriptor(node, key);
      if (!field?.enumerable || !('value' in field)) invalid();
      visit(field.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function only(value: Fields, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

const flags = ['required', 'deprecated', 'allowEmptyValue', 'allowReserved', 'explode'];
const annotations = ['description', 'example', 'examples'];

function readHeader(header: unknown): Header | null {
  if (
    !record(header) ||
    !only(header, [...flags, ...annotations, 'style', 'schema']) ||
    flags.some((key) => header[key] !== undefined && typeof header[key] !== 'boolean') ||
    (header.description !== undefined && typeof header.description !== 'string') ||
    (header.examples !== undefined && !record(header.examples)) ||
    (header.style !== undefined && header.style !== 'simple')
  )
    return null;

  const schema = header.schema;
  if (!record(schema)) return null;
  if (schema.type !== 'array') {
    if (
      typeof schema.type !== 'string' ||
      !['string', 'boolean', 'integer', 'number'].includes(schema.type) ||
      ['$ref', 'oneOf', 'anyOf', 'allOf', 'not', 'items'].some((key) => Object.hasOwn(schema, key))
    )
      return null;
    return { kind: 'scalar' };
  }

  const items = schema.items;
  if (
    !only(schema, ['type', 'items', ...annotations]) ||
    !record(items) ||
    items.type !== 'string' ||
    !only(items, ['type', 'enum', ...annotations])
  )
    return null;
  const explode = header.explode === true;
  if (items.enum === undefined) return { kind: 'array', explode, values: null };
  if (!Array.isArray(items.enum) || !items.enum.length) return null;
  const values = new Set<string>();
  for (const member of items.enum) {
    if (typeof member !== 'string' || values.has(member)) return null;
    values.add(member);
  }
  return { kind: 'array', explode, values };
}

function readHeaders(response: unknown): Map<string, Header> | null {
  if (
    !record(response) ||
    !only(response, ['description', 'headers', 'content', 'links']) ||
    (response.description !== undefined && typeof response.description !== 'string') ||
    (response.content !== undefined && !record(response.content)) ||
    (response.links !== undefined && !record(response.links))
  )
    return null;
  const headers = new Map<string, Header>();
  if (response.headers === undefined) return headers;
  if (!record(response.headers)) return null;
  for (const [name, value] of Object.entries(response.headers)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const key = name.toLowerCase();
    const header = readHeader(value);
    if (!header || headers.has(key)) return null;
    headers.set(key, header);
  }
  // OpenAPI ignores this entry in a Response Object's headers map.
  headers.delete('content-type');
  return headers;
}

function extract(doc: unknown): Map<string, Response> | null {
  if (
    !record(doc) ||
    !only(doc, ['openapi', 'info', 'paths']) ||
    typeof doc.openapi !== 'string' ||
    !/^3\.[01]\.\d+$/.test(doc.openapi) ||
    (doc.info !== undefined && !record(doc.info)) ||
    !record(doc.paths)
  )
    return null;
  const responses = new Map<string, Response>();
  for (const path of Object.keys(doc.paths).sort()) {
    const item = doc.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'requestBody', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.requestBody !== undefined && !record(op.requestBody)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        !record(op.responses)
      )
        return null;
      for (const status of Object.keys(op.responses).sort()) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const headers = readHeaders(op.responses[status]);
        if (!headers) return null;
        responses.set(JSON.stringify([path, method, status]), { path, method, status, headers });
      }
    }
  }
  return responses;
}

function difference(
  identity: Identity,
  before: Set<string>,
  after: Set<string> | null,
): Finding | null {
  const common = { ...identity, beforeCount: before.size, evidenceLevel: 'static_tool' as const };
  if (!after) return { ...common, code: 'removed-response-header-array-item-enum' };
  const added = [...after].filter((value) => !before.has(value)).sort();
  if (!added.length) return null;
  return {
    ...common,
    code: 'expanded-response-header-array-item-enum',
    afterCount: after.size,
    addedCount: added.length,
    addedValues: added.slice(0, maxAddedValues),
    ...(added.length > maxAddedValues && { valuesTruncated: true }),
  };
}

export function compareOpenApiResponseHeaderArrayItems(before: unknown, after: unknown): Result {
  bound(before);
  bound(after);
  const validatorVersion = OPENAPI_RESPONSE_HEADER_ARRAY_ITEMS_VERSION;
  const inconclusive: Result = {
    validatorVersion,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
  const previous = extract(before);
  const current = extract(after);
  if (!previous || !current) return inconclusive;

  const diagnostics: Finding[] = [];
  let truncated = false;
  for (const [key, { path, method, status, headers }] of previous) {
    const retained = current.get(key);
    if (!retained) continue;
    for (const header of [...headers.keys()].sort()) {
      const next = retained.headers.get(header);
      if (!next) continue;
      const old = headers.get(header)!;
      if (old.kind === 'scalar' && next.kind === 'scalar') continue;
      if (old.kind !== 'array' || next.kind !== 'array' || old.explode !== next.explode)
        return inconclusive;
      if (!old.values) continue;
      const finding = difference({ path, method, status, header }, old.values, next.values);
      if (!finding) continue;
      // Keep checking for ambiguity even after reaching the output limit.
      if (diagnostics.length < maxDiagnostics) diagnostics.push(finding);
      else truncated = true;
    }
  }
  return { validatorVersion, status: 'complete', diagnostics, ...(truncated && { truncated }) };
}
