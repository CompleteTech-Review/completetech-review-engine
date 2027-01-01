/** A bounded comparison of `$request.path` expressions on retained OpenAPI response links. */
export const OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Parameter = { name: string; in: Location; required: boolean };
type Target = { path: string; method: Method };
type ParsedExpression =
  { kind: 'request-path'; name: string; raw: string } | { kind: 'other'; raw: string };
type RawLink = {
  source: Target;
  status: string;
  name: string;
  operationId?: string;
  operationRef?: string;
  parameters: Map<string, ParsedExpression>;
};
type Link = RawLink & { target: Target };
type Operation = Target & { operationId?: string; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'missing-response-link-request-path-parameter';
      source: Target;
      status: string;
      link: string;
      target: Target;
      targetArgument: string;
      sourceParameter: string;
      expression: string;
      evidenceLevel: 'static_tool';
    };

const EXACT_REQUEST_PATH = /^\$request\.path\.([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/;
const SIMPLE_RUNTIME_EXPRESSION = /^\$(?:url|method|statusCode)$/;
const SCALAR_RUNTIME_EXPRESSION =
  /^\$(?:request|response)\.(?:query|header)\.[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const BODY_RUNTIME_EXPRESSION = /^\$(?:request|response)\.body(?:#(?:\/[A-Za-z0-9_.~%-]*)*)?$/;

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

// Bound all data, including fields outside this comparator's supported subset.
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

function operationKey(target: Target): string {
  return JSON.stringify([target.path, target.method]);
}

function parameterKey(parameter: Pick<Parameter, 'name' | 'in'>): string {
  return JSON.stringify([
    parameter.in,
    parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name,
  ]);
}

function parseExpression(expression: string): ParsedExpression | null {
  const exact = EXACT_REQUEST_PATH.exec(expression);
  if (exact) return { kind: 'request-path', name: exact[1]!, raw: expression };
  if (expression.includes('$request.path') || expression.includes('{') || expression.includes('}'))
    return null;
  if (expression.startsWith('$')) {
    if (
      SIMPLE_RUNTIME_EXPRESSION.test(expression) ||
      SCALAR_RUNTIME_EXPRESSION.test(expression) ||
      BODY_RUNTIME_EXPRESSION.test(expression)
    )
      return { kind: 'other', raw: expression };
    return null;
  }
  return { kind: 'other', raw: expression };
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['name', 'in', 'required', 'schema']) ||
      (entry.schema !== undefined && !record(entry.schema)) ||
      typeof entry.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(entry.name) ||
      typeof entry.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(entry.in) ||
      (entry.required !== undefined && typeof entry.required !== 'boolean') ||
      (entry.in === 'path' && entry.required !== true)
    )
      return null;
    const parameter: Parameter = {
      name: entry.name,
      in: entry.in as Location,
      required: entry.required === true,
    };
    const key = parameterKey(parameter);
    if (result.has(key)) return null;
    result.set(key, parameter);
  }
  return result;
}

function targetFromRef(ref: string): Target | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(ref);
  } catch {
    return null;
  }
  const match = /^#\/paths\/([^/]+)\/([a-z]+)$/.exec(decoded);
  if (!match || !(methods as readonly string[]).includes(match[2]!)) return null;
  if (/~(?![01])/.test(match[1]!)) return null;
  const path = match[1]!.replace(/~1/g, '/').replace(/~0/g, '~');
  if (!/^\/[A-Za-z0-9_./{}~-]*$/.test(path)) return null;
  return { path, method: match[2] as Method };
}

function extract(value: unknown): { operations: Map<string, Operation>; links: RawLink[] } | null {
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
  const rawLinks: RawLink[] = [];
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    const inherited = parameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' ||
            !/^[A-Za-z0-9_.-]{1,128}$/.test(op.operationId))) ||
        (op.responses !== undefined && !record(op.responses))
      )
        return null;
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      const source: Target = { path, method };
      const operation: Operation = {
        ...source,
        parameters: effective,
        ...(op.operationId === undefined ? {} : { operationId: op.operationId }),
      };
      operations.set(operationKey(source), operation);
      if (op.responses === undefined) continue;
      for (const status of Object.keys(op.responses).sort(compareStrings)) {
        if (!(status === 'default' || /^[1-5][0-9]{2}$/.test(status))) return null;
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
        if (response.links === undefined) continue;
        for (const name of Object.keys(response.links).sort(compareStrings)) {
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
            (link.operationRef !== undefined && typeof link.operationRef !== 'string') ||
            (link.description !== undefined && typeof link.description !== 'string') ||
            (link.parameters !== undefined && !record(link.parameters))
          )
            return null;
          const mappings = new Map<string, ParsedExpression>();
          if (link.parameters !== undefined) {
            for (const key of Object.keys(link.parameters).sort(compareStrings)) {
              const expression = link.parameters[key];
              if (
                !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(key) ||
                typeof expression !== 'string' ||
                !expression.length
              )
                return null;
              const parsed = parseExpression(expression);
              if (!parsed) return null;
              mappings.set(key, parsed);
            }
          }
          rawLinks.push({
            source,
            status,
            name,
            parameters: mappings,
            ...(typeof link.operationId === 'string' ? { operationId: link.operationId } : {}),
            ...(typeof link.operationRef === 'string' ? { operationRef: link.operationRef } : {}),
          });
        }
      }
    }
  }
  return { operations, links: rawLinks };
}

function resolve(links: RawLink[], operations: Map<string, Operation>): Link[] | null {
  const byId = new Map<string, Operation[]>();
  for (const operation of operations.values())
    if (operation.operationId !== undefined) {
      const found = byId.get(operation.operationId) ?? [];
      found.push(operation);
      byId.set(operation.operationId, found);
    }
  const result: Link[] = [];
  for (const link of links) {
    const target =
      link.operationId !== undefined
        ? byId.get(link.operationId)?.length === 1
          ? byId.get(link.operationId)![0]
          : undefined
        : targetFromRef(link.operationRef!);
    if (!target) return null;
    const resolved = operations.get(operationKey(target));
    if (!resolved) return null;
    for (const key of link.parameters.keys()) {
      if (
        ![...resolved.parameters.values()].some(
          (p) =>
            p.name === key || (p.in === 'header' && p.name.toLowerCase() === key.toLowerCase()),
        )
      )
        return null;
    }
    result.push({ ...link, target: { path: target.path, method: target.method } });
  }
  return result;
}

function linkKey(link: Link): string {
  return JSON.stringify([link.source.path, link.source.method, link.status, link.name]);
}

function hasEffectivePathParameter(operation: Operation, name: string): boolean {
  return operation.parameters.has(parameterKey({ in: 'path', name }));
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Resolves exact `$request.path.<name>` response link expressions against effective source path parameters. */
export function compareOpenApiResponseLinkPathValues(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldInventory = extract(before);
  const newInventory = extract(after);
  const oldLinks = oldInventory && resolve(oldInventory.links, oldInventory.operations);
  const newLinks = newInventory && resolve(newInventory.links, newInventory.operations);
  if (!oldInventory || !newInventory || !oldLinks || !newLinks) return inconclusive();

  const previousByKey = new Map(oldLinks.map((link) => [linkKey(link), link]));
  const currentByKey = new Map(newLinks.map((link) => [linkKey(link), link]));
  // A map guards against ambiguous duplicate normalized link identities.
  if (previousByKey.size !== oldLinks.length || currentByKey.size !== newLinks.length)
    return inconclusive();

  for (const oldLink of oldLinks) {
    const sourceOp = oldInventory.operations.get(operationKey(oldLink.source))!;
    for (const expression of oldLink.parameters.values()) {
      if (
        expression.kind === 'request-path' &&
        !hasEffectivePathParameter(sourceOp, expression.name)
      )
        return inconclusive();
    }
  }

  const diagnostics: Diagnostic[] = [];
  for (const current of newLinks) {
    const sourceOp = newInventory.operations.get(operationKey(current.source))!;
    const retained = previousByKey.has(linkKey(current));
    for (const [targetArgument, expression] of [...current.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      if (expression.kind !== 'request-path') continue;
      if (hasEffectivePathParameter(sourceOp, expression.name)) continue;
      if (!retained) return inconclusive();
      diagnostics.push({
        code: 'missing-response-link-request-path-parameter',
        source: current.source,
        status: current.status,
        link: current.name,
        target: current.target,
        targetArgument,
        sourceParameter: expression.name,
        expression: expression.raw,
        evidenceLevel: 'static_tool',
      });
    }
  }

  diagnostics.sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
