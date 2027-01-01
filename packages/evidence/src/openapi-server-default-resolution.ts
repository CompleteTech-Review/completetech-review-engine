/** Offline comparison of the first effective OpenAPI server with its declared defaults. */
export const OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; servers: unknown };
type Resolution = { template: string; expanded: string; used: Map<string, string> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'server-default-url-changed';
      path: string;
      method: Method;
      changedDefaultNames: readonly string[];
      evidenceLevel: 'static_tool';
    };
type Result = {
  validatorVersion: typeof OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
};

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

// Bound the whole decoded graph, including ignored servers and opaque metadata.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  const invalid = () => new Error('invalid or oversized input');
  function visit(node: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw invalid();
    if (typeof node === 'string') {
      if (node.length > 512) throw invalid();
      return;
    }
    if (node === null || typeof node === 'boolean' || Number.isFinite(node)) return;
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) throw invalid();
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (array ? node.length > 1000 || keys.length !== node.length + 1 : keys.length > 1000)
      throw invalid();
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > 512 || (array && key !== String(index)))
        throw invalid();
      const field = Object.getOwnPropertyDescriptor(node, key);
      if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
      visit(field.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function operations(doc: unknown): Map<string, Operation> | null {
  if (
    !record(doc) ||
    !only(doc, ['openapi', 'info', 'servers', 'paths']) ||
    typeof doc.openapi !== 'string' ||
    !/^3\.[01]\.\d+$/.test(doc.openapi) ||
    (doc.info !== undefined && !record(doc.info)) ||
    !record(doc.paths)
  )
    return null;

  const result = new Map<string, Operation>();
  for (const path of Object.keys(doc.paths).sort()) {
    const item = doc.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['servers', 'parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    const inherited = item.servers === undefined ? doc.servers : item.servers;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['servers', 'parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      // Only absence inherits. Even a null override must mask the enclosing list.
      const servers = op.servers === undefined ? inherited : op.servers;
      result.set(`${method} ${path}`, { path, method, servers });
    }
  }
  return result;
}

function simpleValue(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]+$/.test(value);
}

function defaults(variables: unknown): Map<string, string> | null {
  const result = new Map<string, string>();
  if (variables === undefined) return result;
  if (!record(variables)) return null;
  for (const [name, binding] of Object.entries(variables)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/.test(name) ||
      !record(binding) ||
      !only(binding, ['default', 'enum', 'description']) ||
      !simpleValue(binding.default) ||
      (binding.description !== undefined && typeof binding.description !== 'string')
    )
      return null;
    const choices = binding.enum;
    if (
      choices !== undefined &&
      (!Array.isArray(choices) || !choices.every(simpleValue) || !choices.includes(binding.default))
    )
      return null;
    result.set(name, binding.default);
  }
  return result;
}

function supportedUrl(url: string): boolean {
  const parts = /^https:\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?(\/.*)?$/.exec(url);
  if (!parts) return false;
  const [, host, port, path] = parts;
  if (!host || host.length > 253 || (port && Number(port) > 65535)) return false;
  if (!host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    return false;
  return (
    !path ||
    path === '/' ||
    path
      .slice(1)
      .split('/')
      .every((part) => simpleValue(part) && part !== '.' && part !== '..')
  );
}

function resolve(server: unknown): Resolution | null {
  if (
    !record(server) ||
    !only(server, ['url', 'variables', 'description']) ||
    (server.description !== undefined && typeof server.description !== 'string') ||
    typeof server.url !== 'string' ||
    !server.url.startsWith('https://')
  )
    return null;
  const bindings = defaults(server.variables);
  if (!bindings) return null;

  const template = server.url;
  const used = new Map<string, string>();
  let expanded = '';
  let offset = 0;
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    const name = match[1]!;
    const value = bindings.get(name);
    if (value === undefined) return null;
    used.set(name, value);
    expanded += template.slice(offset, match.index) + value;
    if (expanded.length > 512) return null;
    offset = match.index + match[0].length;
  }
  expanded += template.slice(offset);
  // Any unmatched braces or nested expressions also fail the literal URL grammar.
  if (expanded.length > 512 || !supportedUrl(expanded)) return null;
  return { template, expanded, used };
}

function inconclusive(): Result {
  return {
    validatorVersion: OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compare exact expansions for retained operations without resolving any network address. */
export function compareOpenApiServerDefaultResolution(before: unknown, after: unknown): Result {
  bound(before);
  bound(after);
  const previous = operations(before);
  const current = operations(after);
  if (!previous || !current) return inconclusive();

  // A document or path list can supply the default for many operations.
  const cache = new Map<unknown, Resolution>();
  function first(servers: unknown): Resolution | null {
    if (!Array.isArray(servers) || servers.length === 0) return null;
    const cached = cache.get(servers);
    if (cached) return cached;
    const resolution = resolve(servers[0]);
    if (resolution) cache.set(servers, resolution);
    return resolution;
  }

  const diagnostics: Diagnostic[] = [];
  for (const [key, operation] of previous) {
    const retained = current.get(key);
    if (!retained) continue;
    const oldServer = first(operation.servers);
    const newServer = first(retained.servers);
    if (!oldServer || !newServer) return inconclusive();
    if (oldServer.expanded === newServer.expanded) continue;

    const changedDefaultNames =
      oldServer.template === newServer.template
        ? [...oldServer.used.keys()]
            .filter((name) => oldServer.used.get(name) !== newServer.used.get(name))
            .sort()
        : [];
    diagnostics.push({
      code: 'server-default-url-changed',
      path: operation.path,
      method: operation.method,
      changedDefaultNames,
      evidenceLevel: 'static_tool',
    });
  }
  return {
    validatorVersion: OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
