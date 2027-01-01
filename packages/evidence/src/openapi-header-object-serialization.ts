/** A narrow comparison of effective serialization for retained inline OpenAPI header objects. */
export const OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Serialization = { style: 'simple'; explode: boolean };
type Header = { name: string; objectSchema: boolean; serialization: Serialization | null };
type Operation = { path: string; method: Method; headers: Map<string, Header> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-header-object-serialization';
      path: string;
      method: Method;
      header: string;
      before: Serialization;
      after: Serialization;
      evidenceLevel: 'static_tool';
    };

const primitiveTypes = new Set(['string', 'number', 'integer', 'boolean']);
const reservedHeaders = new Set(['accept', 'content-type', 'authorization']);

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

function flatObjectSchema(value: unknown): boolean {
  if (
    !record(value) ||
    !only(value, ['type', 'properties']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return false;
  return Object.values(value.properties).every(
    (property) =>
      record(property) &&
      only(property, ['type']) &&
      typeof property.type === 'string' &&
      primitiveTypes.has(property.type),
  );
}

function serialization(parameter: Record<string, unknown>): Serialization | null {
  if (!flatObjectSchema(parameter.schema)) return null;
  if (parameter.style !== undefined && parameter.style !== 'simple') return null;
  if (parameter.explode !== undefined && typeof parameter.explode !== 'boolean') return null;
  return { style: 'simple', explode: parameter.explode ?? false };
}

function parameters(value: unknown): Map<string, Header> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Header>();
  for (const parameter of value) {
    if (
      !record(parameter) ||
      typeof parameter.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(parameter.name) ||
      typeof parameter.in !== 'string'
    )
      return null;
    if (parameter.in !== 'header') continue;
    const key = parameter.name.toLowerCase();
    if (reservedHeaders.has(key)) continue;
    if (
      !only(parameter, ['name', 'in', 'required', 'schema', 'style', 'explode']) ||
      (parameter.required !== undefined && typeof parameter.required !== 'boolean') ||
      (parameter.style !== undefined && typeof parameter.style !== 'string') ||
      (parameter.explode !== undefined && typeof parameter.explode !== 'boolean') ||
      (parameter.schema !== undefined && !record(parameter.schema))
    )
      return null;
    if (result.has(key)) return null;
    result.set(key, {
      name: parameter.name,
      objectSchema: record(parameter.schema) && parameter.schema.type === 'object',
      serialization: serialization(parameter),
    });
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
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const local = parameters(operation.parameters);
      if (!local) return null;
      const headers = new Map(inherited);
      for (const [key, header] of local) headers.set(key, header);
      result.set(JSON.stringify([path, method]), { path, method, headers });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares effective style/explode changes on retained inline flat header objects. */
export function compareOpenApiHeaderObjectSerialization(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [operationKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(operationKey);
    if (!currentOperation) continue;
    for (const [headerKey, oldHeader] of [...oldOperation.headers].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentHeader = currentOperation.headers.get(headerKey);
      if (!currentHeader) continue;
      if (!oldHeader.objectSchema && !currentHeader.objectSchema) continue;
      if (!oldHeader.serialization || !currentHeader.serialization) return inconclusive();
      if (oldHeader.serialization.explode !== currentHeader.serialization.explode) {
        diagnostics.push({
          code: 'changed-header-object-serialization',
          path: currentOperation.path,
          method: currentOperation.method,
          header: currentHeader.name,
          before: { ...oldHeader.serialization },
          after: { ...currentHeader.serialization },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
