/** A narrow offline detector for newly colliding exploded form-style OpenAPI query object keys. */
export const OPENAPI_QUERY_NAME_EXPANSION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const ignoredHeaders = new Set(['accept', 'content-type', 'authorization']);
const scalarTypes = new Set(['string', 'number', 'integer', 'boolean']);
const allowedScalarKeywords = [
  'type',
  'format',
  'enum',
  'default',
  'description',
  'nullable',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
] as const;
const allowedObjectKeywords = ['type', 'properties', 'required', 'additionalProperties'] as const;

type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Origin = 'path' | 'operation';
type ParameterIdentity = { name: string; in: 'query'; origin: Origin };
type QuerySchema = { kind: 'scalar' } | { kind: 'object'; properties: readonly string[] };
type Parameter = {
  name: string;
  in: Location;
  origin: Origin;
  explodedForm: boolean;
  querySchema: QuerySchema | null;
};
type Collision = {
  objectParameter: ParameterIdentity;
  peerParameter: ParameterIdentity;
  key: string;
};
type Operation = {
  path: string;
  method: Method;
  collisions: Map<string, Collision>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-query-name-expansion-collision';
      path: string;
      method: Method;
      objectParameter: ParameterIdentity;
      peerParameter: ParameterIdentity;
      key: string;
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

// Traverse ignored and unsupported data too, bounding work and refusing non-JSON graphs.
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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRef);
  if (!record(value)) return false;
  if (Object.hasOwn(value, '$ref')) return true;
  return Object.values(value).some(hasRef);
}

function isScalarSchema(schema: unknown): boolean {
  return (
    record(schema) &&
    only(schema, allowedScalarKeywords) &&
    typeof schema.type === 'string' &&
    scalarTypes.has(schema.type)
  );
}

function classifyQuerySchema(schema: unknown): QuerySchema | null {
  if (!record(schema) || hasRef(schema)) return null;
  if (isScalarSchema(schema)) return { kind: 'scalar' };
  if (
    !only(schema, allowedObjectKeywords) ||
    schema.type !== 'object' ||
    !record(schema.properties) ||
    (schema.additionalProperties !== undefined && schema.additionalProperties !== false)
  ) {
    return null;
  }
  const properties: string[] = [];
  for (const name of Object.keys(schema.properties).sort(compareText)) {
    const propertySchema = schema.properties[name];
    if (!isScalarSchema(propertySchema)) return null;
    properties.push(name);
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return null;
    const seen = new Set<string>();
    for (const name of schema.required) {
      if (typeof name !== 'string' || seen.has(name) || !Object.hasOwn(schema.properties, name)) {
        return null;
      }
      seen.add(name);
    }
  }
  return { kind: 'object', properties };
}

function parameters(value: unknown, origin: Origin): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['name', 'in', 'required', 'schema', 'style', 'explode']) ||
      (entry.schema !== undefined && (!record(entry.schema) || hasRef(entry.schema))) ||
      (entry.style !== undefined && typeof entry.style !== 'string') ||
      (entry.explode !== undefined && typeof entry.explode !== 'boolean') ||
      typeof entry.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(entry.name) ||
      typeof entry.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(entry.in) ||
      (entry.required !== undefined && typeof entry.required !== 'boolean') ||
      (entry.in === 'path' && entry.required !== true)
    ) {
      return null;
    }
    const location = entry.in as Location;
    const nameKey = location === 'header' ? entry.name.toLowerCase() : entry.name;
    if (location === 'header' && ignoredHeaders.has(nameKey)) continue;

    let explodedForm = false;
    let querySchema: QuerySchema | null = null;
    if (location === 'query') {
      const style = entry.style ?? 'form';
      if (style !== 'form') return null;
      explodedForm = entry.explode ?? true;
      querySchema = classifyQuerySchema(entry.schema);
      if (!querySchema) return null;
    }

    const key = JSON.stringify([location, nameKey]);
    if (result.has(key)) return null;
    result.set(key, {
      name: entry.name,
      in: location,
      origin,
      explodedForm,
      querySchema,
    });
  }
  return result;
}

function queryCollisions(effective: Map<string, Parameter>): Map<string, Collision> | null {
  const queryParams = [...effective.values()]
    .filter((parameter) => parameter.in === 'query')
    .sort((a, b) => compareText(a.name, b.name));
  const queryByName = new Map(queryParams.map((parameter) => [parameter.name, parameter]));
  const emittedOwners = new Map<string, Parameter>();
  const collisions = new Map<string, Collision>();

  for (const parameter of queryParams) {
    if (!parameter.explodedForm || parameter.querySchema?.kind !== 'object') continue;
    for (const property of parameter.querySchema.properties) {
      // Property-to-property collisions between two exploded objects are outside the scalar-peer subset.
      if (emittedOwners.has(property)) return null;
      emittedOwners.set(property, parameter);

      if (property === parameter.name) continue;
      const peer = queryByName.get(property);
      if (!peer) continue;
      // Non-scalar peer collisions are outside the explicit scalar-peer subset.
      if (peer.querySchema?.kind !== 'scalar') return null;

      const collisionKey = JSON.stringify([parameter.name, peer.name, property]);
      collisions.set(collisionKey, {
        objectParameter: { name: parameter.name, in: 'query', origin: parameter.origin },
        peerParameter: { name: peer.name, in: 'query', origin: peer.origin },
        key: property,
      });
    }
  }
  return collisions;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareText)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    ) {
      return null;
    }
    const inherited = parameters(item.parameters, 'path');
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      ) {
        return null;
      }
      const local = parameters(operation.parameters, 'operation');
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      const collisions = queryCollisions(effective);
      if (!collisions) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        collisions,
      });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_QUERY_NAME_EXPANSION_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only newly colliding keys from exploded form-style query objects and scalar query peers. */
export function compareOpenApiQueryNameExpansion(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_QUERY_NAME_EXPANSION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, current] of newOperations) {
    const oldOperation = oldOperations.get(opKey);
    for (const collisionKey of [...current.collisions.keys()].sort(compareText)) {
      if (oldOperation?.collisions.has(collisionKey)) continue;
      const collision = current.collisions.get(collisionKey);
      if (!collision) continue;
      diagnostics.push({
        code: 'new-query-name-expansion-collision',
        path: current.path,
        method: current.method,
        objectParameter: collision.objectParameter,
        peerParameter: collision.peerParameter,
        key: collision.key,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
