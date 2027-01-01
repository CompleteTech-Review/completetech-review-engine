/** Offline compatibility checks for literal request bodies on retained response links. */
export const OPENAPI_RESPONSE_LINK_BODY_TARGET_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Target = { path: string; method: Method };
type Operation = Target & { operationId?: string; required: Set<string> };
type Link = {
  source: Target;
  status: string;
  name: string;
  operationId?: string;
  operationRef?: string;
  body?: Record<string, unknown>;
  target?: Target;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'response-link-body-missing-required-properties';
      source: Target;
      status: string;
      link: string;
      target: Target;
      missing: readonly string[];
      evidenceLevel: 'static_tool';
    };

function cmp(a: string, b: string): number {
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
function only(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).every((key) => keys.includes(key));
}
function key(target: Target): string {
  return JSON.stringify([target.path, target.method]);
}
function schemaRequired(schema: unknown): Set<string> | null {
  if (
    !record(schema) ||
    !only(schema, [
      '$schema',
      'title',
      'description',
      'type',
      'properties',
      'required',
      'additionalProperties',
    ])
  )
    return null;
  if (schema.type !== undefined && schema.type !== 'object') return null;
  if (schema.title !== undefined && typeof schema.title !== 'string') return null;
  if (schema.description !== undefined && typeof schema.description !== 'string') return null;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
    return null;
  if (schema.properties !== undefined && !record(schema.properties)) return null;
  const properties = schema.properties ?? {};
  if (
    Object.values(properties).some(
      (property) => !record(property) || Object.hasOwn(property, '$ref'),
    )
  )
    return null;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((v) => typeof v !== 'string'))
  )
    return null;
  const required = new Set((schema.required as string[] | undefined) ?? []);
  if ([...required].some((name) => !Object.hasOwn(properties, name))) return null;
  return required;
}
function targetRef(ref: string): Target | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(ref);
  } catch {
    return null;
  }
  const match = /^#\/paths\/([^/]+)\/([a-z]+)$/.exec(decoded);
  if (!match || !(methods as readonly string[]).includes(match[2]!) || /~(?![01])/.test(match[1]!))
    return null;
  const path = match[1]!.replace(/~1/g, '/').replace(/~0/g, '~');
  return /^\/[A-Za-z0-9_./{}~-]*$/.test(path) ? { path, method: match[2] as Method } : null;
}
function literalBody(v: unknown): Record<string, unknown> | null {
  if (!record(v)) return null;
  return v;
}
function extract(value: unknown): { operations: Map<string, Operation>; links: Link[] } | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths) ||
    (value.info !== undefined && !record(value.info))
  )
    return null;
  const operations = new Map<string, Operation>();
  const links: Link[] = [];
  for (const path of Object.keys(value.paths).sort(cmp)) {
    const item = value.paths[path];
    if (!/^\/[A-Za-z0-9_./{}~-]*$/.test(path) || !record(item) || !only(item, methods)) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['operationId', 'requestBody', 'responses']) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(op.operationId)))
      )
        return null;
      let required = new Set<string>();
      if (op.requestBody !== undefined) {
        if (
          !record(op.requestBody) ||
          !only(op.requestBody, ['description', 'required', 'content']) ||
          !record(op.requestBody.content) ||
          (op.requestBody.required !== undefined && typeof op.requestBody.required !== 'boolean')
        )
          return null;
        const json = op.requestBody.content['application/json'];
        if (json !== undefined) {
          if (!record(json) || !only(json, ['schema', 'examples', 'example', 'encoding']))
            return null;
          const parsed = schemaRequired(json.schema);
          if (!parsed) return null;
          required = parsed;
        }
        if (Object.keys(op.requestBody.content).some((m) => m !== 'application/json')) return null;
      }
      const source: Target = { path, method };
      const operation: Operation = {
        ...source,
        required,
        ...(typeof op.operationId === 'string' ? { operationId: op.operationId } : {}),
      };
      operations.set(key(source), operation);
      if (op.responses === undefined) continue;
      if (!record(op.responses)) return null;
      for (const status of Object.keys(op.responses).sort(cmp)) {
        if (!(status === 'default' || /^[1-5][0-9]{2}$/.test(status))) return null;
        const response = op.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        if (response.links === undefined) continue;
        if (!record(response.links)) return null;
        for (const name of Object.keys(response.links).sort(cmp)) {
          const link = response.links[name];
          if (
            !/^[A-Za-z0-9_.-]{1,128}$/.test(name) ||
            !record(link) ||
            !only(link, [
              'operationId',
              'operationRef',
              'requestBody',
              'parameters',
              'description',
              'server',
            ]) ||
            (link.operationId === undefined) === (link.operationRef === undefined)
          )
            return null;
          if (
            link.operationId !== undefined &&
            (typeof link.operationId !== 'string' ||
              !/^[A-Za-z0-9_.-]{1,128}$/.test(link.operationId))
          )
            return null;
          let body: Record<string, unknown> | undefined;
          if (link.requestBody !== undefined) {
            const parsed = literalBody(link.requestBody);
            if (!parsed) return null;
            body = parsed;
          }
          if (link.operationRef !== undefined && typeof link.operationRef !== 'string') return null;
          links.push({
            source,
            status,
            name,
            ...(typeof link.operationId === 'string' ? { operationId: link.operationId } : {}),
            ...(typeof link.operationRef === 'string' ? { operationRef: link.operationRef } : {}),
            ...(body ? { body } : {}),
          });
        }
      }
    }
  }
  const byId = new Map<string, Operation[]>();
  for (const op of operations.values())
    if (op.operationId) byId.set(op.operationId, [...(byId.get(op.operationId) ?? []), op]);
  for (const link of links) {
    const target = link.operationId
      ? byId.get(link.operationId)?.length === 1
        ? byId.get(link.operationId)![0]
        : undefined
      : targetRef(link.operationRef!);
    if (!target || !operations.has(key(target))) return null;
    link.target = { path: target.path, method: target.method };
  }
  return { operations, links };
}
function linkKey(link: Link): string {
  return JSON.stringify([link.source.path, link.source.method, link.status, link.name]);
}
function missing(body: Record<string, unknown> | undefined, required: Set<string>): string[] {
  return [...required].filter((name) => !body || !Object.hasOwn(body, name)).sort(cmp);
}
/** Compares literal JSON object keys on retained response links without evaluating expressions. */
export function compareOpenApiResponseLinkBodyTargets(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_BODY_TARGET_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const old = extract(before);
  const current = extract(after);
  if (!old || !current)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_BODY_TARGET_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const oldByKey = new Map(old.links.map((link) => [linkKey(link), link]));
  const newByKey = new Map(current.links.map((link) => [linkKey(link), link]));
  if (oldByKey.size !== old.links.length || newByKey.size !== current.links.length)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_BODY_TARGET_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const prev of old.links) {
    const now = newByKey.get(linkKey(prev));
    if (
      !now ||
      !prev.body ||
      !now.body ||
      !prev.target ||
      !now.target ||
      key(prev.target) !== key(now.target)
    )
      continue;
    const oldTarget = old.operations.get(key(prev.target));
    const newTarget = current.operations.get(key(now.target));
    if (!oldTarget || !newTarget) continue;
    const previouslyMissing = new Set(missing(prev.body, oldTarget.required));
    if (previouslyMissing.size) continue;
    const absent = missing(now.body, newTarget.required).filter(
      (name) => !previouslyMissing.has(name),
    );
    if (absent.length)
      diagnostics.push({
        code: 'response-link-body-missing-required-properties',
        source: now.source,
        status: now.status,
        link: now.name,
        target: now.target,
        missing: absent,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_BODY_TARGET_VERSION,
    status: 'complete',
    diagnostics,
  };
}
