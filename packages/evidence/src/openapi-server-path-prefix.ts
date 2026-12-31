/** A narrow offline comparison of literal HTTPS server path prefixes in OpenAPI 3.x documents. */
export const OPENAPI_SERVER_PATH_PREFIX_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Server = { origin: string; prefix: string };
type Operation = { path: string; method: Method; servers: readonly Server[] };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'server-path-prefix-lost';
      path: string;
      method: Method;
      lostPrefixes: readonly string[];
      addedPrefixes: readonly string[];
      evidenceLevel: 'static_tool';
    };

const serverUrlPattern =
  /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::([1-9][0-9]{0,4}))?(\/.*)?$/;
const pathPrefixPattern = /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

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

function parseServerUrl(value: string): Server | null {
  if (!value.startsWith('https://')) return null;
  if (/[^\x21-\x7e]|[{}?#\\@%]/.test(value)) return null;
  const match = serverUrlPattern.exec(value);
  if (!match) return null;
  const host = match[1];
  const port = match[2];
  const rawPath = match[3] ?? '';
  if (!host) return null;
  if (port !== undefined) {
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535 || port === '443')
      return null;
  }
  let prefix = '/';
  if (rawPath !== '' && rawPath !== '/') {
    if (!pathPrefixPattern.test(rawPath)) return null;
    if (rawPath.split('/').some((segment) => segment === '.' || segment === '..')) return null;
    prefix = rawPath;
  }
  return { origin: port !== undefined ? `https://${host}:${port}` : `https://${host}`, prefix };
}

function parseServers(value: unknown): readonly Server[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) return null;
  const result: Server[] = [];
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['url', 'description']) ||
      typeof entry.url !== 'string' ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    const parsed = parseServerUrl(entry.url);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

function validateParameters(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    )
      return false;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const key = JSON.stringify([p.in, nameKey]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'servers', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const rootServers = parseServers(value.servers);
  if (rootServers === null) return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['servers', 'parameters', ...methods]) ||
      !validateParameters(item.parameters)
    )
      return null;
    const pathServers = parseServers(item.servers);
    if (pathServers === null) return null;
    const inheritedServers = pathServers ?? rootServers;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['servers', 'parameters', 'operationId', 'responses']) ||
        !validateParameters(op.parameters) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const opServers = parseServers(op.servers);
      if (opServers === null) return null;
      const effectiveServers = opServers ?? inheritedServers;
      if (!effectiveServers) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        servers: effectiveServers,
      });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_SERVER_PATH_PREFIX_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only the documented subset, not runtime routing or compatibility. */
export function compareOpenApiServerPathPrefixes(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_SERVER_PATH_PREFIX_VERSION;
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
    const origins = new Set<string>();
    const oldPrefixes = new Set<string>();
    const newPrefixes = new Set<string>();
    for (const server of oldOperation.servers) {
      origins.add(server.origin);
      oldPrefixes.add(server.prefix);
    }
    for (const server of current.servers) {
      origins.add(server.origin);
      newPrefixes.add(server.prefix);
    }
    if (origins.size !== 1) return inconclusive();
    const lostPrefixes = [...oldPrefixes]
      .filter((prefix) => !newPrefixes.has(prefix))
      .sort(compareStrings);
    if (lostPrefixes.length === 0) continue;
    const addedPrefixes = [...newPrefixes]
      .filter((prefix) => !oldPrefixes.has(prefix))
      .sort(compareStrings);
    diagnostics.push({
      code: 'server-path-prefix-lost',
      path: current.path,
      method: current.method,
      lostPrefixes,
      addedPrefixes,
      evidenceLevel: 'static_tool',
    });
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    const pathOrder = compareStrings(a.path, b.path);
    if (pathOrder !== 0) return pathOrder;
    return methods.indexOf(a.method) - methods.indexOf(b.method);
  });
  return {
    validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
    status: 'complete',
    diagnostics,
  };
}
