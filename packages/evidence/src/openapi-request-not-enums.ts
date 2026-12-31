/** A narrow comparison of finite inline OpenAPI 3.1 JSON request string domains. */
export const OPENAPI_REQUEST_NOT_ENUMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Domain = { values: readonly string[]; empty: boolean };
type Operation = { path: string; method: Method; properties: Map<string, Domain> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'excluded-request-enum-values';
      path: string;
      method: Method;
      mediaType: 'application/json';
      property: string;
      removedValues: readonly string[];
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'emptied-request-enum-domain';
      path: string;
      method: Method;
      mediaType: 'application/json';
      property: string;
      beforeCount: number;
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

function stringSet(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || seen.has(entry)) return null;
    seen.add(entry);
  }
  return [...seen].sort(compareStrings);
}

function domain(value: unknown): Domain | undefined | null {
  if (!record(value)) return undefined;
  if (['$ref', '$dynamicRef', 'allOf', 'anyOf', 'oneOf'].some((key) => Object.hasOwn(value, key)))
    return undefined;
  if (typeof value.type !== 'string') return undefined;
  if (value.type !== 'string') return null;
  if (!only(value, ['type', 'enum', 'not'])) return undefined;
  const values = stringSet(value.enum);
  if (!values) return undefined;
  const denied = new Set<string>();
  if (value.not !== undefined) {
    if (!record(value.not) || !only(value.not, ['enum', 'const'])) return undefined;
    const hasEnum = Object.hasOwn(value.not, 'enum');
    const hasConst = Object.hasOwn(value.not, 'const');
    if (hasEnum === hasConst) return undefined;
    if (hasEnum) {
      const entries = stringSet(value.not.enum);
      if (!entries) return undefined;
      for (const entry of entries) denied.add(entry);
    } else {
      if (typeof value.not.const !== 'string') return undefined;
      denied.add(value.not.const);
    }
  }
  const effective = values.filter((entry) => !denied.has(entry));
  return { values: effective, empty: effective.length === 0 };
}

function properties(value: unknown): Map<string, Domain> | null | undefined {
  if (!record(value) || !only(value, ['type', 'properties', 'required']) || value.type !== 'object')
    return undefined;
  if (value.properties !== undefined && !record(value.properties)) return undefined;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return undefined;
    const names = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || names.has(name)) return undefined;
      names.add(name);
    }
  }
  const result = new Map<string, Domain>();
  for (const name of Object.keys(value.properties ?? {}).sort(compareStrings)) {
    const extracted = domain(value.properties![name]);
    if (extracted === undefined) return undefined;
    if (extracted) result.set(name, extracted);
  }
  return result;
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
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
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
      let extracted: Map<string, Domain> | null = null;
      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.required !== undefined && typeof body.required !== 'boolean') ||
          !record(body.content)
        )
          return null;
        let json: unknown;
        let foundJson = false;
        for (const mediaType of Object.keys(body.content)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          if (mediaType.toLowerCase() !== 'application/json') continue;
          if (foundJson) return null;
          foundJson = true;
          const media = body.content[mediaType];
          if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
            return null;
          json = media.schema;
        }
        if (foundJson) {
          extracted = properties(json) ?? null;
          if (!extracted) return null;
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, properties: extracted });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion: OPENAPI_REQUEST_NOT_ENUMS_VERSION as typeof OPENAPI_REQUEST_NOT_ENUMS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares finite string domains from enum and simple not enum/const on retained JSON fields. */
export function compareOpenApiRequestNotEnums(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_NOT_ENUMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  const operations = [...oldOperations].sort(([a], [b]) => compareStrings(a, b));
  for (const [key, oldOperation] of operations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.properties || !current.properties) continue;
    for (const [property, oldDomain] of oldOperation.properties) {
      const next = current.properties.get(property);
      if (!next) continue;
      const removedValues = oldDomain.values
        .filter((entry) => !next.values.includes(entry))
        .sort(compareStrings);
      if (next.empty && !oldDomain.empty) {
        diagnostics.push({
          code: 'emptied-request-enum-domain',
          path: current.path,
          method: current.method,
          mediaType: 'application/json',
          property,
          beforeCount: oldDomain.values.length,
          evidenceLevel: 'static_tool',
        });
      } else if (removedValues.length > 0) {
        diagnostics.push({
          code: 'excluded-request-enum-values',
          path: current.path,
          method: current.method,
          mediaType: 'application/json',
          property,
          removedValues,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return { validatorVersion: OPENAPI_REQUEST_NOT_ENUMS_VERSION, status: 'complete', diagnostics };
}
