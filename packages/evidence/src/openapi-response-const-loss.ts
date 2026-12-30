/** A narrow comparison of promised scalar constants on inline JSON responses. */
export const OPENAPI_RESPONSE_CONST_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Scalar = string | number | boolean | null;
type Property = { required: boolean; constant: Scalar | undefined; valid: boolean };
type Properties = Map<string, Property>;
type Operation = { path: string; method: Method; responses: Map<string, Properties | null> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-response-const';
      reason: 'different-const' | 'expanded-domain';
      path: string;
      method: Method;
      status: string;
      property: string;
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

function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function same(a: Scalar, b: Scalar): boolean {
  return typeof a === typeof b && Object.is(a, b);
}

function property(value: unknown, required: boolean): Property {
  if (!record(value)) return { required, constant: undefined, valid: false };
  if (!only(value, ['type', 'const', 'enum']))
    return { required, constant: undefined, valid: false };
  if (!Object.hasOwn(value, 'const') && !Object.hasOwn(value, 'enum'))
    return { required, constant: undefined, valid: true };
  let constant: Scalar | undefined;
  if (Object.hasOwn(value, 'const')) {
    if (!scalar(value.const)) return { required, constant: undefined, valid: false };
    constant = value.const;
  }
  if (Object.hasOwn(value, 'enum')) {
    if (!Array.isArray(value.enum) || value.enum.length === 0 || value.enum.some((v) => !scalar(v)))
      return { required, constant: undefined, valid: false };
    const choices = value.enum as Scalar[];
    if (choices.some((v, i) => choices.slice(0, i).some((prior) => same(prior, v))))
      return { required, constant: undefined, valid: false };
    if (constant !== undefined && !choices.some((v) => same(v, constant!)))
      return { required, constant: undefined, valid: false };
    if (constant === undefined && choices.length === 1) constant = choices[0];
  }
  if (Object.hasOwn(value, 'type')) {
    const type = value.type;
    const matches = (v: Scalar): boolean =>
      type === 'null'
        ? v === null
        : type === 'integer'
          ? typeof v === 'number' && Number.isInteger(v)
          : type === 'number'
            ? typeof v === 'number'
            : type === 'string'
              ? typeof v === 'string'
              : type === 'boolean'
                ? typeof v === 'boolean'
                : false;
    const choices = Array.isArray(value.enum) ? (value.enum as Scalar[]) : [];
    if (
      !['null', 'integer', 'number', 'string', 'boolean'].includes(type as string) ||
      (constant !== undefined && !matches(constant)) ||
      choices.some((choice) => !matches(choice))
    )
      return { required, constant: undefined, valid: false };
  }
  return { required, constant, valid: true };
}

function objectProperties(value: unknown): Properties | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (
      !Array.isArray(value.required) ||
      value.required.some((item) => typeof item !== 'string') ||
      new Set(value.required).size !== value.required.length
    )
      return null;
    for (const item of value.required) required.add(item as string);
  }
  const result: Properties = new Map();
  for (const name of Object.keys(value.properties).sort(compareStrings))
    result.set(name, property(value.properties[name], required.has(name)));
  return result;
}

function responses(value: unknown): Map<string, Properties | null> | null {
  if (!record(value)) return null;
  const result = new Map<string, Properties | null>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    if (response.content === undefined) {
      result.set(status, null);
      continue;
    }
    if (!record(response.content)) return null;
    const jsonKeys = Object.keys(response.content).filter(
      (key) => key.toLowerCase() === 'application/json',
    );
    if (jsonKeys.length > 1) return null;
    if (jsonKeys.length === 0) {
      result.set(status, null);
      continue;
    }
    const media = response.content[jsonKeys[0]!];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    const extracted = objectProperties(media.schema);
    if (!extracted) return null;
    result.set(status, extracted);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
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
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!record(operation) || !only(operation, ['parameters', 'operationId', 'responses']))
        return null;
      const operationResponses = responses(operation.responses);
      if (!operationResponses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses: operationResponses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_CONST_LOSS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_CONST_LOSS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Finds loss or expansion of a required scalar constant on a retained response property. */
export function compareOpenApiResponseConstLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_CONST_LOSS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldProperties] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentProperties = current.responses.get(status);
      if (!oldProperties || !currentProperties) continue;
      for (const [name, original] of [...oldProperties].sort(([a], [b]) => compareStrings(a, b))) {
        if (!original.required || original.constant === undefined || !currentProperties.has(name))
          continue;
        const next = currentProperties.get(name)!;
        if (!next.required) continue;
        if (!original.valid || !next.valid) return inconclusive();
        if (next.constant === undefined) {
          diagnostics.push({
            code: 'lost-response-const',
            reason: 'expanded-domain',
            path: current.path,
            method: current.method,
            status,
            property: name,
            evidenceLevel: 'static_tool',
          });
        } else if (!same(original.constant, next.constant)) {
          diagnostics.push({
            code: 'lost-response-const',
            reason: 'different-const',
            path: current.path,
            method: current.method,
            status,
            property: name,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return { validatorVersion: OPENAPI_RESPONSE_CONST_LOSS_VERSION, status: 'complete', diagnostics };
}
