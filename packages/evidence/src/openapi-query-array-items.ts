/** A narrow comparison of effective item domains for retained OpenAPI query arrays. */
export const OPENAPI_QUERY_ARRAY_ITEMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean';
type Scalar = string | number | boolean;
type ItemDomain = { type: PrimitiveType; enumValues: readonly Scalar[] | null };
type Serialization = { style: 'form' | 'spaceDelimited' | 'pipeDelimited'; explode: boolean };
type Parameter = {
  name: string;
  in: Location;
  domain: ItemDomain | null;
  arraySchema: 'array' | 'other' | 'unsupported';
  serialization: Serialization | null;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'narrowed-query-array-items';
      path: string;
      method: Method;
      parameter: { name: string; in: 'query' };
      removedDomain: { type: PrimitiveType; enumValues: readonly Scalar[] | null };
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

function scalarKey(value: Scalar): string {
  return `${typeof value}:${JSON.stringify(value)}`;
}

function itemDomain(schema: unknown): ItemDomain | null {
  if (
    !record(schema) ||
    !only(schema, ['type', 'items']) ||
    schema.type !== 'array' ||
    !record(schema.items) ||
    !only(schema.items, ['type', 'enum'])
  )
    return null;
  const item = schema.items;
  if (
    item.type !== 'string' &&
    item.type !== 'number' &&
    item.type !== 'integer' &&
    item.type !== 'boolean'
  )
    return null;
  if (!Object.hasOwn(item, 'enum')) return { type: item.type, enumValues: null };
  if (!Array.isArray(item.enum) || item.enum.length === 0) return null;
  const values: Scalar[] = [];
  const seen = new Set<string>();
  for (const value of item.enum) {
    if (
      (item.type === 'string' && typeof value !== 'string') ||
      ((item.type === 'number' || item.type === 'integer') && typeof value !== 'number') ||
      (item.type === 'boolean' && typeof value !== 'boolean')
    )
      return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    if (item.type === 'integer' && typeof value === 'number' && !Number.isInteger(value))
      return null;
    const key = scalarKey(value as Scalar);
    if (seen.has(key)) return null;
    seen.add(key);
    values.push(value as Scalar);
  }
  values.sort((a, b) => compareStrings(scalarKey(a), scalarKey(b)));
  return { type: item.type, enumValues: values };
}

function arraySchemaKind(schema: unknown): 'array' | 'other' | 'unsupported' {
  if (schema === undefined) return 'other';
  if (!record(schema) || Object.hasOwn(schema, '$ref')) return 'unsupported';
  if (schema.type !== 'array') return 'other';
  return itemDomain(schema) ? 'array' : 'unsupported';
}

function serialization(param: Record<string, unknown>): Serialization | null {
  const rawStyle = param.style ?? 'form';
  if (rawStyle !== 'form' && rawStyle !== 'spaceDelimited' && rawStyle !== 'pipeDelimited')
    return null;
  if (param.explode !== undefined && typeof param.explode !== 'boolean') return null;
  const explode = param.explode ?? rawStyle === 'form';
  if (rawStyle !== 'form' && explode) return null;
  return { style: rawStyle, explode };
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema', 'style', 'explode']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      (p.style !== undefined && typeof p.style !== 'string') ||
      (p.explode !== undefined && typeof p.explode !== 'boolean') ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    )
      return null;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const kind = arraySchemaKind(p.schema);
    const entry: Parameter = {
      name: p.name,
      in: p.in as Location,
      domain: itemDomain(p.schema),
      arraySchema: kind,
      serialization: p.in === 'query' ? serialization(p) : null,
    };
    const key = JSON.stringify([entry.in, nameKey]);
    if (result.has(key)) return null;
    result.set(key, entry);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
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
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function sameSerialization(a: Serialization, b: Serialization): boolean {
  return a.style === b.style && a.explode === b.explode;
}
function subset(old: ItemDomain, current: ItemDomain): boolean {
  const acceptedType = (value: Scalar): boolean =>
    old.type === current.type ||
    (old.type === 'integer' && current.type === 'number') ||
    (old.type === 'number' &&
      current.type === 'integer' &&
      typeof value === 'number' &&
      Number.isInteger(value));
  if (old.enumValues !== null)
    return old.enumValues.every(
      (value) =>
        acceptedType(value) &&
        (current.enumValues === null ||
          current.enumValues.some((candidate) => scalarKey(candidate) === scalarKey(value))),
    );
  return (
    (old.type === current.type || (old.type === 'integer' && current.type === 'number')) &&
    current.enumValues === null
  );
}
function removedDomain(old: ItemDomain, current: ItemDomain): ItemDomain {
  if (old.enumValues !== null) {
    const retained = old.enumValues.filter((value) => {
      const acceptedType =
        old.type === current.type ||
        (old.type === 'integer' && current.type === 'number') ||
        (old.type === 'number' &&
          current.type === 'integer' &&
          typeof value === 'number' &&
          Number.isInteger(value));
      return (
        acceptedType &&
        (current.enumValues === null ||
          current.enumValues.some((candidate) => scalarKey(candidate) === scalarKey(value)))
      );
    });
    return {
      type: old.type,
      enumValues: old.enumValues.filter(
        (value) => !retained.some((item) => scalarKey(item) === scalarKey(value)),
      ),
    };
  }
  return { type: old.type, enumValues: old.enumValues };
}

/** Reports item-domain narrowing for retained inline query arrays with unchanged effective serialization. */
export function compareOpenApiQueryArrayItems(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_QUERY_ARRAY_ITEMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_QUERY_ARRAY_ITEMS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [paramKey, oldParam] of [...oldOperation.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const current = currentOperation.parameters.get(paramKey);
      if (!current || oldParam.in !== 'query' || current.in !== 'query') continue;
      if (oldParam.arraySchema === 'unsupported' || current.arraySchema === 'unsupported')
        return {
          validatorVersion: OPENAPI_QUERY_ARRAY_ITEMS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      if (oldParam.arraySchema === 'other' || current.arraySchema === 'other') continue;
      if (!oldParam.domain || !current.domain || !oldParam.serialization || !current.serialization)
        return {
          validatorVersion: OPENAPI_QUERY_ARRAY_ITEMS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      if (!sameSerialization(oldParam.serialization, current.serialization)) continue;
      if (!subset(oldParam.domain, current.domain)) {
        const removed = removedDomain(oldParam.domain, current.domain);
        diagnostics.push({
          code: 'narrowed-query-array-items',
          path: currentOperation.path,
          method: currentOperation.method,
          parameter: { name: current.name, in: 'query' },
          removedDomain: { type: removed.type, enumValues: removed.enumValues },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return { validatorVersion: OPENAPI_QUERY_ARRAY_ITEMS_VERSION, status: 'complete', diagnostics };
}
