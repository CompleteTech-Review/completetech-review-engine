/** A bounded offline comparison of response body sources used by retained OpenAPI links. */
export const OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitiveTypes = ['string', 'number', 'integer', 'boolean', 'array'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Target = { path: string; method: Method };
type Parameter = { name: string; in: Location; required: boolean };
type ObjectSchema = {
  kind: 'object';
  properties: Map<string, SchemaNode>;
  required: Set<string>;
};
type SchemaNode =
  ObjectSchema | { kind: 'non-object' } | { kind: 'unsupported' } | { kind: 'missing' };
type RawLink = {
  source: Target;
  status: string;
  name: string;
  operationId?: string;
  operationRef?: string;
  parameters: Map<string, string>;
};
type Link = RawLink & { target: Target };
type Operation = Target & {
  operationId?: string;
  parameters: Map<string, Parameter>;
  responses: Map<string, Map<string, SchemaNode>>;
};
type LossReason = 'absent' | 'optional';
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-link-body-source';
      source: Target;
      status: string;
      link: string;
      parameter: string;
      mediaType: string;
      pointer: string;
      segments: readonly string[];
      reason: LossReason;
      atPath: readonly string[];
      segment: string;
      segmentIndex: number;
      evidenceLevel: 'static_tool';
    };
type ParsedExpression =
  | { kind: 'non-body' }
  | { kind: 'pointer'; pointer: string; segments: string[] }
  | { kind: 'malformed' };
type Resolution =
  | { status: 'guaranteed' }
  | { status: 'inconclusive' }
  | { status: LossReason; atPath: string[]; segment: string; segmentIndex: number };

const unsupportedSchemaKeys = new Set([
  '$ref',
  'oneOf',
  'anyOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'dependentSchemas',
  'patternProperties',
]);
const allowedSchemaKeys = [
  'type',
  'properties',
  'required',
  'description',
  'title',
  'format',
  'example',
  'items',
  'nullable',
] as const;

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
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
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
function parseSchema(value: unknown): SchemaNode {
  if (value === undefined) return { kind: 'missing' };
  if (!record(value)) return { kind: 'unsupported' };
  for (const key of Object.keys(value)) {
    if (unsupportedSchemaKeys.has(key)) return { kind: 'unsupported' };
  }
  if (!only(value, allowedSchemaKeys)) return { kind: 'unsupported' };
  if (value.nullable === true) return { kind: 'unsupported' };
  if (value.nullable !== undefined && typeof value.nullable !== 'boolean')
    return { kind: 'unsupported' };
  if (value.description !== undefined && typeof value.description !== 'string')
    return { kind: 'unsupported' };
  if (value.title !== undefined && typeof value.title !== 'string') return { kind: 'unsupported' };
  if (value.format !== undefined && typeof value.format !== 'string')
    return { kind: 'unsupported' };
  if (typeof value.type !== 'string') return { kind: 'unsupported' };
  if (value.type === 'object') {
    if (value.properties !== undefined && !record(value.properties)) return { kind: 'unsupported' };
    const rawProps = value.properties ?? {};
    const properties = new Map<string, SchemaNode>();
    for (const key of Object.keys(rawProps).sort(compareStrings)) {
      properties.set(key, parseSchema(rawProps[key]));
    }
    if (value.required !== undefined && !Array.isArray(value.required))
      return { kind: 'unsupported' };
    const rawRequired = (value.required ?? []) as unknown[];
    if (rawRequired.some((name) => typeof name !== 'string')) return { kind: 'unsupported' };
    const requiredList = rawRequired as string[];
    const required = new Set(requiredList);
    if (required.size !== requiredList.length || requiredList.some((name) => !properties.has(name)))
      return { kind: 'unsupported' };
    return { kind: 'object', properties, required };
  }
  if ((primitiveTypes as readonly string[]).includes(value.type)) {
    return { kind: 'non-object' };
  }
  return { kind: 'unsupported' };
}
function parseBodyExpression(expression: string): ParsedExpression {
  if (!expression.startsWith('$response.body')) return { kind: 'non-body' };
  if (expression === '$response.body') return { kind: 'non-body' };
  if (!expression.startsWith('$response.body#')) return { kind: 'malformed' };
  const pointer = expression.slice('$response.body#'.length);
  if (pointer === '') return { kind: 'non-body' };
  if (!pointer.startsWith('/')) return { kind: 'malformed' };
  const rawSegments = pointer.slice(1).split('/');
  const segments: string[] = [];
  for (const raw of rawSegments) {
    if (/~(?![01])/.test(raw)) return { kind: 'malformed' };
    segments.push(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return { kind: 'pointer', pointer, segments };
}
function resolvePointer(schema: SchemaNode, segments: string[]): Resolution {
  if (schema.kind === 'unsupported') return { status: 'inconclusive' };
  if (schema.kind !== 'object') {
    return { status: 'absent', atPath: [segments[0]!], segment: segments[0]!, segmentIndex: 0 };
  }
  let current: ObjectSchema = schema;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (!current.properties.has(segment)) {
      return {
        status: 'absent',
        atPath: segments.slice(0, i + 1),
        segment,
        segmentIndex: i,
      };
    }
    if (!current.required.has(segment)) {
      return {
        status: 'optional',
        atPath: segments.slice(0, i + 1),
        segment,
        segmentIndex: i,
      };
    }
    const next = current.properties.get(segment)!;
    if (next.kind === 'unsupported') return { status: 'inconclusive' };
    if (i < segments.length - 1) {
      if (next.kind !== 'object') {
        const child = segments[i + 1]!;
        return {
          status: 'absent',
          atPath: segments.slice(0, i + 2),
          segment: child,
          segmentIndex: i + 1,
        };
      }
      current = next;
    }
  }
  return { status: 'guaranteed' };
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
      const responses = new Map<string, Map<string, SchemaNode>>();
      const operation: Operation = {
        ...source,
        parameters: effective,
        responses,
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
        const mediaSchemas = new Map<string, SchemaNode>();
        if (response.content !== undefined) {
          for (const rawMediaType of Object.keys(response.content).sort(compareStrings)) {
            const media = response.content[rawMediaType];
            if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
              return null;
            const mediaType = rawMediaType.toLowerCase();
            if (mediaSchemas.has(mediaType)) return null;
            mediaSchemas.set(mediaType, parseSchema(media.schema));
          }
        }
        responses.set(status, mediaSchemas);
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
function inconclusive(): {
  validatorVersion: typeof OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares response body JSON Pointer sources referenced by retained OpenAPI response links. */
export function compareOpenApiLinkBodySourceLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION;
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
  const currentByKey = new Map(newLinks.map((link) => [linkKey(link), link]));
  const previousByKey = new Map(oldLinks.map((link) => [linkKey(link), link]));
  if (previousByKey.size !== oldLinks.length || currentByKey.size !== newLinks.length)
    return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const oldLink of oldLinks) {
    const current = currentByKey.get(linkKey(oldLink));
    if (!current || !sameTarget(oldLink.target, current.target)) continue;
    const oldMedia =
      oldInventory.operations.get(operationKey(oldLink.target)) !== undefined
        ? oldInventory.operations.get(operationKey(oldLink.source))?.responses.get(oldLink.status)
        : undefined;
    const newMedia = newInventory.operations
      .get(operationKey(current.source))
      ?.responses.get(current.status);
    if (!oldMedia || !newMedia) continue;

    for (const [paramName, oldExpression] of oldLink.parameters) {
      const parsedOld = parseBodyExpression(oldExpression);
      if (parsedOld.kind === 'malformed') return inconclusive();
      if (parsedOld.kind === 'non-body') continue;

      if (!current.parameters.has(paramName)) continue;
      const newExpression = current.parameters.get(paramName)!;
      const parsedNew = parseBodyExpression(newExpression);
      if (parsedNew.kind === 'malformed') return inconclusive();
      if (parsedNew.kind === 'non-body') continue;

      for (const mediaType of [...oldMedia.keys()].sort(compareStrings)) {
        const oldSchema = oldMedia.get(mediaType)!;
        if (oldSchema.kind === 'unsupported') return inconclusive();
        if (oldSchema.kind !== 'object') continue;

        const beforeResolution = resolvePointer(oldSchema, parsedOld.segments);
        if (beforeResolution.status === 'inconclusive') return inconclusive();
        if (beforeResolution.status !== 'guaranteed') continue;

        const newSchema = newMedia.get(mediaType);
        if (newSchema === undefined) {
          diagnostics.push({
            code: 'lost-link-body-source',
            source: current.source,
            status: current.status,
            link: current.name,
            parameter: paramName,
            mediaType,
            pointer: parsedNew.pointer,
            segments: parsedNew.segments,
            reason: 'absent',
            atPath: [parsedNew.segments[0]!],
            segment: parsedNew.segments[0]!,
            segmentIndex: 0,
            evidenceLevel: 'static_tool',
          });
          continue;
        }
        const afterResolution = resolvePointer(newSchema, parsedNew.segments);
        if (afterResolution.status === 'inconclusive') return inconclusive();
        if (afterResolution.status === 'guaranteed') continue;

        diagnostics.push({
          code: 'lost-link-body-source',
          source: current.source,
          status: current.status,
          link: current.name,
          parameter: paramName,
          mediaType,
          pointer: parsedNew.pointer,
          segments: parsedNew.segments,
          reason: afterResolution.status,
          atPath: afterResolution.atPath,
          segment: afterResolution.segment,
          segmentIndex: afterResolution.segmentIndex,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
