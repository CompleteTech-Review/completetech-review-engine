/** A bounded comparison of bindings on retained OpenAPI response links. */
export const OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Parameter = { name: string; in: Location; required: boolean };
type Target = { path: string; method: Method };
type RawLink = {
  source: Target;
  status: string;
  name: string;
  operationId?: string;
  operationRef?: string;
  parameters: Map<string, string>;
};
type Link = RawLink & { target: Target };
type Operation = Target & { operationId?: string; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-required-link-parameter-binding';
      source: Target;
      status: string;
      link: string;
      target: Target;
      parameter: { name: string; in: Location };
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'new-required-link-target-parameter';
      source: Target;
      status: string;
      link: string;
      target: Target;
      parameter: { name: string; in: Location };
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'changed-response-link-target';
      source: Target;
      status: string;
      link: string;
      beforeTarget: Target;
      afterTarget: Target;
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
          const mappings = new Map<string, string>();
          if (link.parameters !== undefined) {
            for (const key of Object.keys(link.parameters).sort(compareStrings)) {
              const expression = link.parameters[key];
              if (
                !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(key) ||
                typeof expression !== 'string' ||
                !expression.length
              )
                return null;
              mappings.set(key, expression);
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
function sameTarget(a: Target, b: Target): boolean {
  return a.path === b.path && a.method === b.method;
}
function hasBinding(bindings: Map<string, string>, parameter: Parameter): boolean {
  return [...bindings.keys()].some(
    (name) =>
      name === parameter.name ||
      (parameter.in === 'header' && name.toLowerCase() === parameter.name.toLowerCase()),
  );
}

/** Compares complete normalized response-link inventories without evaluating expressions. */
export function compareOpenApiResponseLinkParameterLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldInventory = extract(before);
  const newInventory = extract(after);
  const oldLinks = oldInventory && resolve(oldInventory.links, oldInventory.operations);
  const newLinks = newInventory && resolve(newInventory.links, newInventory.operations);
  if (!oldInventory || !newInventory || !oldLinks || !newLinks)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const currentByKey = new Map(newLinks.map((link) => [linkKey(link), link]));
  const previousByKey = new Map(oldLinks.map((link) => [linkKey(link), link]));
  const diagnostics: Diagnostic[] = [];
  for (const oldLink of oldLinks) {
    const current = currentByKey.get(linkKey(oldLink));
    if (!current) continue;
    if (!sameTarget(oldLink.target, current.target)) {
      diagnostics.push({
        code: 'changed-response-link-target',
        source: current.source,
        status: current.status,
        link: current.name,
        beforeTarget: oldLink.target,
        afterTarget: current.target,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const oldTarget = oldInventory.operations.get(operationKey(oldLink.target))!;
    const newTarget = newInventory.operations.get(operationKey(current.target))!;
    for (const [key, parameter] of [...newTarget.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const wasRequired = oldTarget.parameters.get(key)?.required === true;
      if (parameter.required && !wasRequired)
        diagnostics.push({
          code: 'new-required-link-target-parameter',
          source: current.source,
          status: current.status,
          link: current.name,
          target: current.target,
          parameter: { name: parameter.name, in: parameter.in },
          evidenceLevel: 'static_tool',
        });
      else if (
        parameter.required &&
        hasBinding(oldLink.parameters, parameter) &&
        !hasBinding(current.parameters, parameter)
      )
        diagnostics.push({
          code: 'removed-required-link-parameter-binding',
          source: current.source,
          status: current.status,
          link: current.name,
          target: current.target,
          parameter: { name: parameter.name, in: parameter.in },
          evidenceLevel: 'static_tool',
        });
    }
  }
  // A map guards against ambiguous duplicate normalized link identities.
  if (previousByKey.size !== oldLinks.length || currentByKey.size !== newLinks.length)
    return {
      validatorVersion: OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  diagnostics.sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
