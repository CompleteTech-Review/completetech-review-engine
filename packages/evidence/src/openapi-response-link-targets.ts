/** A bounded comparison of named response links and inline operationId targets. */
export const OPENAPI_RESPONSE_LINK_TARGETS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; operationId?: string };
type Link = { name: string; operationId: string };
type Response = { path: string; method: Method; status: string; links: Map<string, Link> };
type Inventory = {
  operations: Map<string, Operation>;
  ids: Map<string, Operation[]>;
  responses: Map<string, Response>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-response-link';
      path: string;
      method: Method;
      status: string;
      linkName: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'broken-response-link-target';
      path: string;
      method: Method;
      status: string;
      linkName: string;
      oldTarget: { path: string; method: Method; operationId: string };
      reason: 'absent' | 'ambiguous' | 'different-operation';
      evidenceLevel: 'static_tool';
    };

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
const only = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

function extract(value: unknown): Inventory | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const operations = new Map<string, Operation>();
  const ids = new Map<string, Operation[]>();
  const responses = new Map<string, Response>();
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        !record(op.responses)
      )
        return null;
      const operation: Operation = {
        path,
        method,
        ...(typeof op.operationId === 'string' ? { operationId: op.operationId } : {}),
      };
      operations.set(JSON.stringify([path, method]), operation);
      if (operation.operationId !== undefined)
        ids.set(operation.operationId, [...(ids.get(operation.operationId) ?? []), operation]);
      for (const status of Object.keys(op.responses).sort()) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'headers', 'content', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.headers !== undefined && !record(response.headers)) ||
          (response.content !== undefined && !record(response.content)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        const links = new Map<string, Link>();
        for (const name of Object.keys(response.links ?? {}).sort()) {
          const link = (response.links as Record<string, unknown>)[name];
          if (
            !record(link) ||
            !only(link, [
              'operationId',
              'operationRef',
              'parameters',
              'requestBody',
              'description',
              'server',
            ]) ||
            link.operationRef !== undefined ||
            typeof link.operationId !== 'string' ||
            link.operationId.length > 128 ||
            (link.parameters !== undefined && !record(link.parameters)) ||
            (link.description !== undefined && typeof link.description !== 'string') ||
            (link.server !== undefined && !record(link.server))
          )
            return null;
          links.set(name, { name, operationId: link.operationId });
        }
        responses.set(JSON.stringify([path, method, status]), { path, method, status, links });
      }
    }
  }
  return { operations, ids, responses };
}

/** Reports broken or removed named links only for retained source responses. */
export function compareOpenApiResponseLinkTargets(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_TARGETS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldDoc = extract(before);
  const newDoc = extract(after);
  if (!oldDoc || !newDoc)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, response] of newDoc.responses) {
    const oldResponse = oldDoc.responses.get(key);
    for (const link of response.links.values()) {
      if (
        (newDoc.ids.get(link.operationId)?.length ?? 0) === 0 &&
        !oldResponse?.links.has(link.name)
      )
        return {
          validatorVersion: OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
    }
  }
  for (const [key, oldResponse] of oldDoc.responses) {
    const current = newDoc.responses.get(key);
    if (!current || oldResponse.links.size === 0) continue;
    for (const oldLink of oldResponse.links.values()) {
      const oldTargets = oldDoc.ids.get(oldLink.operationId) ?? [];
      if (oldTargets.length !== 1)
        return {
          validatorVersion: OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      const oldTarget = oldTargets[0]!;
      const source = {
        path: oldResponse.path,
        method: oldResponse.method,
        status: oldResponse.status,
        linkName: oldLink.name,
      };
      const newLink = current.links.get(oldLink.name);
      if (!newLink) {
        diagnostics.push({
          code: 'removed-response-link',
          ...source,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const targets = newDoc.ids.get(newLink.operationId) ?? [];
      const reason =
        targets.length === 0
          ? 'absent'
          : targets.length > 1
            ? 'ambiguous'
            : JSON.stringify([targets[0]!.path, targets[0]!.method]) !==
                JSON.stringify([oldTarget.path, oldTarget.method])
              ? 'different-operation'
              : undefined;
      if (reason)
        diagnostics.push({
          code: 'broken-response-link-target',
          ...source,
          oldTarget: {
            path: oldTarget.path,
            method: oldTarget.method,
            operationId: oldLink.operationId,
          },
          reason,
          evidenceLevel: 'static_tool',
        });
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      a.path.localeCompare(b.path) ||
      methods.indexOf(a.method) - methods.indexOf(b.method) ||
      a.status.localeCompare(b.status) ||
      a.linkName.localeCompare(b.linkName) ||
      a.code.localeCompare(b.code)
    );
  });
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
