/** A bounded comparison of source headers used by retained inline response links. */
export const OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Target = { path: string; method: Method };
type Entry = {
  source: Target;
  status: string;
  link: string;
  parameter: string;
  expression: string;
  header: string;
  declared: boolean;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-response-link-header-source';
      source: Target;
      status: string;
      link: string;
      parameter: string;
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
function validParameters(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (parameter) =>
          record(parameter) &&
          only(parameter, ['name', 'in', 'required', 'schema']) &&
          typeof parameter.name === 'string' &&
          typeof parameter.in === 'string' &&
          ['query', 'header', 'path', 'cookie'].includes(parameter.in) &&
          (parameter.required === undefined || typeof parameter.required === 'boolean') &&
          (parameter.schema === undefined || record(parameter.schema)),
      ))
  );
}
function sourceEntries(value: unknown): Entry[] | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    (value.info !== undefined && !record(value.info)) ||
    !record(value.paths)
  )
    return null;
  const entries: Entry[] = [];
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      !validParameters(item.parameters)
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['responses', 'operationId', 'parameters']) ||
        !validParameters(op.parameters) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(op.operationId)))
      )
        return null;
      if (op.responses === undefined) continue;
      if (!record(op.responses)) return null;
      for (const status of Object.keys(op.responses).sort(compareStrings)) {
        if (!(status === 'default' || /^[1-5][0-9]{2}$/.test(status))) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'headers', 'content', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.content !== undefined && !record(response.content)) ||
          (response.headers !== undefined && !record(response.headers)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        const headers = new Map<string, string>();
        if (response.headers !== undefined) {
          for (const name of Object.keys(response.headers).sort(compareStrings)) {
            const declaration = response.headers[name];
            if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name) || !record(declaration))
              return null;
            const folded = name.toLowerCase();
            if (headers.has(folded) || Object.hasOwn(declaration, '$ref')) return null;
            headers.set(folded, name);
          }
        }
        if (response.links === undefined) continue;
        for (const linkName of Object.keys(response.links).sort(compareStrings)) {
          const link = response.links[linkName];
          if (
            !/^[A-Za-z0-9_.-]{1,128}$/.test(linkName) ||
            !record(link) ||
            !only(link, [
              'operationId',
              'operationRef',
              'parameters',
              'requestBody',
              'description',
              'server',
            ]) ||
            (link.operationId === undefined) === (link.operationRef === undefined) ||
            (link.operationId !== undefined && typeof link.operationId !== 'string') ||
            (link.operationRef !== undefined && typeof link.operationRef !== 'string') ||
            (link.parameters !== undefined && !record(link.parameters))
          )
            return null;
          if (link.parameters === undefined) continue;
          for (const parameter of Object.keys(link.parameters).sort(compareStrings)) {
            const expression = link.parameters[parameter];
            if (
              !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(parameter) ||
              typeof expression !== 'string' ||
              !expression
            )
              return null;
            const match = /^\$response\.header\.([A-Za-z0-9!#$%&'*+.^_`|~-]{1,128})$/.exec(
              expression,
            );
            if (match) {
              entries.push({
                source: { path, method },
                status,
                link: linkName,
                parameter,
                expression,
                header: match[1]!,
                declared: headers.has(match[1]!.toLowerCase()),
              });
            }
          }
        }
      }
    }
  }
  return entries;
}
function key(e: Entry): string {
  const match = /^\$response\.header\.(.+)$/.exec(e.expression);
  return JSON.stringify([
    e.source.path,
    e.source.method,
    e.status,
    e.link,
    e.parameter,
    match ? `$response.header.${match[1]!.toLowerCase()}` : e.expression,
  ]);
}
/** Compares source response header declarations for literal response.header link expressions. */
export function compareOpenApiResponseLinkHeaderLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const previous = sourceEntries(before);
  const current = sourceEntries(after);
  if (!previous || !current)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const currentKeys = new Set(current.map(key));
  const diagnostics: Diagnostic[] = [];
  const currentDeclarations = declarations(after);
  if (!currentDeclarations)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  for (const entry of previous) {
    if (!entry.declared || !currentKeys.has(key(entry))) continue;
    const scope = JSON.stringify([entry.source.path, entry.source.method, entry.status]);
    if (!currentDeclarations.get(scope)?.has(entry.header.toLowerCase()))
      diagnostics.push({
        code: 'removed-response-link-header-source',
        source: entry.source,
        status: entry.status,
        link: entry.link,
        parameter: entry.parameter,
        header: entry.header,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
function declarations(value: unknown): Map<string, Set<string>> | null {
  if (!record(value) || !record(value.paths)) return null;
  const result = new Map<string, Set<string>>();
  for (const path of Object.keys(value.paths)) {
    const item = value.paths[path];
    if (!record(item)) return null;
    for (const method of methods) {
      const op = item[method];
      if (op === undefined) continue;
      if (!record(op)) return null;
      if (!record(op.responses)) continue;
      for (const status of Object.keys(op.responses)) {
        const response = op.responses[status];
        if (!record(response)) continue;
        const scope = JSON.stringify([path, method, status]);
        const set = new Set(
          Object.keys(record(response.headers) ? response.headers : {}).map((name) =>
            name.toLowerCase(),
          ),
        );
        result.set(scope, set);
      }
    }
  }
  return result;
}
