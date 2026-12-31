/** A narrow comparison of guarded conditional requirements in OpenAPI 3.1 JSON request schemas. */
export const OPENAPI_REQUEST_DEPENDENT_VALUES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = string | number | boolean | null;
type Condition = { discriminator: string; value: Primitive; required: ReadonlySet<string> };
type Operation = {
  path: string;
  method: Method;
  unconditional: ReadonlySet<string>;
  conditions: Map<string, Condition> | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-conditional-request-property';
      path: string;
      method: Method;
      discriminator: string;
      value: Primitive;
      property: string;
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

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function names(value: unknown): ReadonlySet<string> | undefined {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) return undefined;
  const result = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || result.has(name)) return undefined;
    result.add(name);
  }
  return result;
}

function conditionKey(discriminator: string, value: Primitive): string {
  return JSON.stringify([discriminator, value]);
}

function conditional(
  schema: Record<string, unknown>,
  unconditional: ReadonlySet<string>,
): Map<string, Condition> | null | undefined {
  if (Object.hasOwn(schema, 'else')) return undefined;
  if (schema.if === undefined && schema.then === undefined) return null;
  if (
    !record(schema.if) ||
    !record(schema.then) ||
    !only(schema.if, ['required', 'properties']) ||
    !only(schema.then, ['required'])
  )
    return undefined;
  const guarded = names(schema.if.required);
  const thenRequired = names(schema.then.required);
  if (!guarded || !thenRequired || !record(schema.if.properties)) return undefined;
  const result = new Map<string, Condition>();
  const discriminators = Object.keys(schema.if.properties);
  if (discriminators.length !== 1) return undefined;
  const discriminator = discriminators[0]!;
  const test = schema.if.properties[discriminator];
  if (!record(test) || !only(test, ['const'])) return undefined;
  const value = test.const;
  if (!(
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ))
    return undefined;
  // A property equality without its sole required guard is not a discriminator condition.
  if (!guarded.has(discriminator)) return result;
  if (guarded.size !== 1) return undefined;
  const required = new Set([...thenRequired].filter((name) => !unconditional.has(name)));
  result.set(conditionKey(discriminator, value), { discriminator, value, required });
  return result;
}

function requestSchema(
  value: unknown,
):
  | { unconditional: ReadonlySet<string>; conditions: Map<string, Condition> | null }
  | null
  | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !record(media.schema)) return undefined;
  const schema = media.schema;
  if (
    !only(schema, ['type', 'properties', 'required', 'if', 'then', 'else', 'dependentRequired']) ||
    schema.type !== 'object' ||
    (schema.properties !== undefined && !record(schema.properties))
  )
    return undefined;
  const unconditional = names(schema.required);
  if (!unconditional) return undefined;
  const conditions = conditional(schema, unconditional);
  if (conditions === undefined) return undefined;
  return { unconditional, conditions };
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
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
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const body = requestSchema(op.requestBody);
      if (body === undefined) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        unconditional: body?.unconditional ?? new Set(),
        conditions: body?.conditions ?? null,
      });
    }
  }
  return result;
}

/** Compares newly required conditional companions for matching retained discriminator guards. */
export function compareOpenApiRequestDependentValues(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_DEPENDENT_VALUES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_DEPENDENT_VALUES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || oldOperation.conditions === null || current.conditions === null) continue;
    for (const [identity, next] of current.conditions) {
      const previous = oldOperation.conditions.get(identity);
      if (!previous) continue;
      for (const property of [...next.required].sort()) {
        if (
          !previous.required.has(property) &&
          !oldOperation.unconditional.has(property) &&
          !current.unconditional.has(property)
        )
          diagnostics.push({
            code: 'new-conditional-request-property',
            path: current.path,
            method: current.method,
            discriminator: next.discriminator,
            value: next.value,
            property,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' || b.code === 'inconclusive'
      ? 0
      : a.path.localeCompare(b.path) ||
        a.method.localeCompare(b.method) ||
        a.discriminator.localeCompare(b.discriminator) ||
        JSON.stringify(a.value).localeCompare(JSON.stringify(b.value)) ||
        a.property.localeCompare(b.property),
  );
  return {
    validatorVersion: OPENAPI_REQUEST_DEPENDENT_VALUES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
