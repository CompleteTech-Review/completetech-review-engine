/** Bounded offline comparison of resolved server prefixes on retained response links. */
export const OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Target = { path: string; method: Method };
type Server = { url: string; variables?: Record<string, unknown> };
type Operation = Target & { id?: string; servers?: Server[] };
type Link = { source: Target; status: string; name: string; target: Target; server?: Server };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-response-link-server-prefix';
      source: Target;
      status: string;
      link: string;
      target: Target;
      beforePrefix: string;
      afterPrefix: string;
      evidenceLevel: 'static_tool';
    };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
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
  const visit = (v: unknown, depth: number): void => {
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
  };
  visit(root, 0);
}
const only = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).every((k) => keys.includes(k));
function servers(value: unknown): Server[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length) return null;
  const out: Server[] = [];
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['url', 'description', 'variables']) ||
      typeof entry.url !== 'string' ||
      (entry.description !== undefined && typeof entry.description !== 'string') ||
      (entry.variables !== undefined && !record(entry.variables))
    )
      return null;
    if (entry.variables !== undefined)
      for (const [name, variable] of Object.entries(entry.variables)) {
        if (
          !/^[A-Za-z0-9_.-]{1,128}$/.test(name) ||
          !record(variable) ||
          !only(variable, ['default', 'enum', 'description']) ||
          typeof variable.default !== 'string' ||
          (variable.description !== undefined && typeof variable.description !== 'string') ||
          (variable.enum !== undefined &&
            (!Array.isArray(variable.enum) ||
              variable.enum.some((x) => typeof x !== 'string') ||
              !variable.enum.includes(variable.default)))
        )
          return null;
      }
    out.push({
      url: entry.url,
      ...(entry.variables === undefined ? {} : { variables: entry.variables }),
    });
  }
  return out;
}
function resolvePrefix(server: Server): { origin: string; prefix: string } | null {
  let url = server.url;
  const used = new Set<string>();
  url = url.replace(/\{([^{}]+)\}/g, (_all, name: string) => {
    const variable = server.variables?.[name];
    if (!record(variable) || typeof variable.default !== 'string') throw new Error('unresolved');
    used.add(name);
    return variable.default;
  });
  if (/[{}]|[^\x21-\x7e]|[?#\\@%]/.test(url)) return null;
  const match =
    /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::([1-9][0-9]{0,4}))?(\/.*)?$/.exec(
      url,
    );
  if (!match) return null;
  const port = match[2];
  if (port && (+port > 65535 || port === '443')) return null;
  const path = match[3] ?? '';
  if (
    path &&
    path !== '/' &&
    (!/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(path) ||
      path.split('/').some((p) => p === '.' || p === '..'))
  )
    return null;
  return {
    origin: `https://${match[1]}${port ? `:${port}` : ''}`,
    prefix: path && path !== '/' ? path : '/',
  };
}
function targetRef(ref: string): Target | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(ref);
  } catch {
    return null;
  }
  const m = /^#\/paths\/([^/]+)\/([a-z]+)$/.exec(decoded);
  if (!m || !(methods as readonly string[]).includes(m[2]!) || /~(?![01])/.test(m[1]!)) return null;
  const path = m[1]!.replace(/~1/g, '/').replace(/~0/g, '~');
  return /^\/[A-Za-z0-9_./{}~-]*$/.test(path) ? { path, method: m[2] as Method } : null;
}
function targetKey(t: Target): string {
  return JSON.stringify([t.path, t.method]);
}
function extract(doc: unknown): { operations: Map<string, Operation>; links: Link[] } | null {
  if (
    !record(doc) ||
    !only(doc, ['openapi', 'info', 'servers', 'paths']) ||
    typeof doc.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(doc.openapi) ||
    !record(doc.paths)
  )
    return null;
  const root = servers(doc.servers);
  if (root === null) return null;
  const ops = new Map<string, Operation>();
  const raw: {
    source: Target;
    status: string;
    name: string;
    id?: string;
    ref?: string;
    server?: Server;
  }[] = [];
  for (const path of Object.keys(doc.paths).sort(cmp)) {
    const item = doc.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['servers', 'parameters', ...methods])
    )
      return null;
    const pathServers = servers(item.servers);
    if (pathServers === null) return null;
    for (const method of methods)
      if (Object.hasOwn(item, method)) {
        const op = item[method];
        if (
          !record(op) ||
          !only(op, ['servers', 'parameters', 'operationId', 'responses']) ||
          (op.responses !== undefined && !record(op.responses)) ||
          (op.operationId !== undefined &&
            (typeof op.operationId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(op.operationId)))
        )
          return null;
        const own = servers(op.servers);
        if (own === null) return null;
        const effective = own ?? pathServers ?? root;
        const operation: Operation = {
          path,
          method,
          ...(typeof op.operationId === 'string' ? { id: op.operationId } : {}),
          ...(effective === undefined ? {} : { servers: effective }),
        };
        ops.set(targetKey(operation), operation);
        if (!op.responses) continue;
        for (const status of Object.keys(op.responses).sort(cmp)) {
          const response = op.responses[status];
          if (
            !(status === 'default' || /^[1-5][0-9]{2}$/.test(status)) ||
            !record(response) ||
            !only(response, ['description', 'headers', 'content', 'links']) ||
            (response.links !== undefined && !record(response.links))
          )
            return null;
          if (!response.links) continue;
          for (const name of Object.keys(response.links).sort(cmp)) {
            const link = response.links[name];
            if (
              !/^[A-Za-z0-9_.-]{1,128}$/.test(name) ||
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
              (link.operationId !== undefined &&
                (typeof link.operationId !== 'string' ||
                  !/^[A-Za-z0-9_.-]{1,128}$/.test(link.operationId))) ||
              (link.operationRef !== undefined && typeof link.operationRef !== 'string')
            )
              return null;
            let linkServer: Server | undefined;
            if (link.server !== undefined) {
              const parsed = servers([link.server]);
              if (!parsed) return null;
              linkServer = parsed[0];
            }
            raw.push({
              source: { path, method },
              status,
              name,
              ...(typeof link.operationId === 'string' ? { id: link.operationId } : {}),
              ...(typeof link.operationRef === 'string' ? { ref: link.operationRef } : {}),
              ...(linkServer ? { server: linkServer } : {}),
            });
          }
        }
      }
  }
  const links: Link[] = [];
  const ids = new Map<string, Operation[]>();
  for (const op of ops.values()) if (op.id) ids.set(op.id, [...(ids.get(op.id) ?? []), op]);
  for (const link of raw) {
    const target = link.id
      ? ids.get(link.id)?.length === 1
        ? ids.get(link.id)![0]
        : undefined
      : targetRef(link.ref!);
    if (!target || !ops.has(targetKey(target))) return null;
    links.push({
      source: link.source,
      status: link.status,
      name: link.name,
      target: { path: target.path, method: target.method },
      ...(link.server ? { server: link.server } : {}),
    });
  }
  return { operations: ops, links };
}

function linkKey(link: Link): string {
  return JSON.stringify([link.source.path, link.source.method, link.status, link.name]);
}
function sameTarget(a: Target, b: Target): boolean {
  return a.path === b.path && a.method === b.method;
}
function effectiveServer(link: Link, operations: Map<string, Operation>): Server | null {
  if (link.server) return link.server;
  const declared = operations.get(targetKey(link.target))?.servers;
  if (declared && declared.length !== 1) return null;
  return declared?.[0] ?? { url: 'https://openapi.invalid/' };
}
function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares explicit link servers with resolved target defaults; performs no URL I/O. */
export function compareOpenApiResponseLinkServerDrift(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const old = extract(before);
  const current = extract(after);
  if (!old || !current) return inconclusive();
  const oldByKey = new Map(old.links.map((link) => [linkKey(link), link]));
  const newByKey = new Map(current.links.map((link) => [linkKey(link), link]));
  const diagnostics: Diagnostic[] = [];
  for (const [key, previous] of oldByKey) {
    const next = newByKey.get(key);
    if (!next || !sameTarget(previous.target, next.target)) continue;
    let a: { origin: string; prefix: string } | null;
    let b: { origin: string; prefix: string } | null;
    try {
      const aServer = effectiveServer(previous, old.operations);
      const bServer = effectiveServer(next, current.operations);
      if (!aServer || !bServer) return inconclusive();
      a = resolvePrefix(aServer);
      b = resolvePrefix(bServer);
    } catch {
      return inconclusive();
    }
    if (!a || !b || a.origin !== b.origin) return inconclusive();
    if (a.prefix !== b.prefix)
      diagnostics.push({
        code: 'changed-response-link-server-prefix',
        source: next.source,
        status: next.status,
        link: next.name,
        target: next.target,
        beforePrefix: a.prefix,
        afterPrefix: b.prefix,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      cmp(a.source.path, b.source.path) ||
      methods.indexOf(a.source.method) - methods.indexOf(b.source.method) ||
      cmp(a.status, b.status) ||
      cmp(a.link, b.link)
    );
  });
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
