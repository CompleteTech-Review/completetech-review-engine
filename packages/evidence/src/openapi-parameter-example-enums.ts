/** A bounded comparison of retained inline OpenAPI parameter examples and scalar enums. */
export const OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Scalar = string | number | boolean | null;
type Example = { kind: 'direct' } | { kind: 'named'; name: string };
type Parameter = {
  name: string;
  in: Location;
  enumValues: readonly Scalar[] | null;
  examples: Map<string, Scalar>;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-example-outside-enum';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      example: Example;
      value: Scalar;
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

function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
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

function extractEnum(value: unknown): readonly Scalar[] | null {
  if (
    !record(value) ||
    !only(value, ['type', 'enum']) ||
    !Array.isArray(value.enum) ||
    value.enum.length === 0
  )
    return null;
  if (!['string', 'number', 'integer', 'boolean'].includes(String(value.type))) return null;
  const seen = new Set<string>();
  for (const item of value.enum) {
    if (
      !scalar(item) ||
      typeof item !== (value.type === 'integer' ? 'number' : value.type) ||
      (value.type === 'integer' && !Number.isInteger(item))
    )
      return null;
    const identity = JSON.stringify([typeof item, item]);
    if (seen.has(identity)) return null;
    seen.add(identity);
  }
  return [...value.enum] as Scalar[];
}

function extractExamples(p: Record<string, unknown>): Map<string, Scalar> | null {
  if (p.example !== undefined && p.examples !== undefined) return null;
  const result = new Map<string, Scalar>();
  if (p.example !== undefined) {
    if (!scalar(p.example)) return null;
    result.set('direct', p.example);
  }
  if (p.examples !== undefined) {
    if (!record(p.examples) || Object.keys(p.examples).length === 0) return null;
    for (const name of Object.keys(p.examples).sort(compareStrings)) {
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
      const item = p.examples[name];
      if (
        !record(item) ||
        !only(item, ['summary', 'description', 'value']) ||
        (item.summary !== undefined && typeof item.summary !== 'string') ||
        (item.description !== undefined && typeof item.description !== 'string') ||
        !Object.hasOwn(item, 'value') ||
        !scalar(item.value)
      )
        return null;
      result.set(`named:${name}`, item.value);
    }
  }
  return result;
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['$ref', 'name', 'in', 'required', 'schema', 'example', 'examples']) ||
      p.$ref !== undefined ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true) ||
      (p.schema !== undefined && !record(p.schema))
    )
      return null;
    const exampleValues = extractExamples(p);
    if (!exampleValues) return null;
    const location = p.in as Location;
    const nameKey = location === 'header' ? p.name.toLowerCase() : p.name;
    if (location === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const key = JSON.stringify([location, nameKey]);
    if (result.has(key)) return null;
    result.set(key, {
      name: p.name,
      in: location,
      enumValues: extractEnum(p.schema),
      examples: exampleValues,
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

function inconclusive(): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares retained inline parameter examples against scalar enums on retained operations. */
export function compareOpenApiParameterExampleEnums(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const current = newOperations.get(opKey);
    if (!current) continue;
    for (const [key, oldParameter] of [...oldOperation.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newParameter = current.parameters.get(key);
      if (!newParameter) continue;
      if (oldParameter.examples.size === 0 && newParameter.examples.size === 0) continue;
      if (!oldParameter.enumValues || !newParameter.enumValues) return inconclusive();
      for (const [identity, oldValue] of [...oldParameter.examples].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const value = newParameter.examples.get(identity);
        if (
          value === undefined ||
          !oldParameter.enumValues.some((item) => Object.is(item, oldValue)) ||
          newParameter.enumValues.some((item) => Object.is(item, value))
        )
          continue;
        diagnostics.push({
          code: 'parameter-example-outside-enum',
          path: current.path,
          method: current.method,
          parameter: { name: newParameter.name, in: newParameter.in },
          example:
            identity === 'direct' ? { kind: 'direct' } : { kind: 'named', name: identity.slice(6) },
          value,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
