/** Detects retained scalar OpenAPI parameter examples invalidated by uniqueItems. */
export const OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Scalar = string | number | boolean;
type Example = { id: string; values: readonly Scalar[]; uniqueItems: boolean };
type Parameter = { name: string; location: string; examples: Map<string, Example> };
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-example-duplicates-with-unique-items';
      path: string;
      method: Method;
      parameter: { name: string; in: string };
      example: string;
      duplicateIndices: readonly (readonly [number, number])[];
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
function scalarArray(value: unknown): readonly Scalar[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  return value.every(
    (v) =>
      typeof v === 'string' ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v)),
  )
    ? value
    : null;
}
function typedKey(value: Scalar): string {
  return `${typeof value}:${JSON.stringify(value)}`;
}
function parseExamples(parameter: Record<string, unknown>): Map<string, Example> | null {
  const schema = parameter.schema;
  if (!record(schema)) return new Map();
  if (schema.type !== 'array') return new Map();
  if (
    !only(schema, [
      'type',
      'items',
      'uniqueItems',
      'example',
      'examples',
      'minItems',
      'maxItems',
    ]) ||
    schema.type !== 'array' ||
    !record(schema.items) ||
    !only(schema.items, ['type']) ||
    (schema.items.type !== undefined &&
      !['string', 'number', 'integer', 'boolean'].includes(String(schema.items.type)))
  )
    return null;
  if (
    (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean') ||
    (schema.minItems !== undefined &&
      (!Number.isSafeInteger(schema.minItems) || (schema.minItems as number) < 0)) ||
    (schema.maxItems !== undefined &&
      (!Number.isSafeInteger(schema.maxItems) || (schema.maxItems as number) < 0))
  )
    return null;
  const result = new Map<string, Example>();
  const add = (id: string, raw: unknown): boolean => {
    const values = scalarArray(raw);
    if (!values) return false;
    if (result.has(id)) return false;
    result.set(id, { id, values, uniqueItems: schema.uniqueItems === true });
    return true;
  };
  if (Object.hasOwn(schema, 'example') && !add('schema:example', schema.example)) return null;
  if (schema.examples !== undefined) {
    if (!Array.isArray(schema.examples)) return null;
    for (let i = 0; i < schema.examples.length; i++)
      if (!add(`schema:examples:${i}`, schema.examples[i])) return null;
  }
  if (Object.hasOwn(parameter, 'example') && !add('parameter:example', parameter.example))
    return null;
  if (parameter.examples !== undefined) {
    if (!record(parameter.examples)) return null;
    for (const name of Object.keys(parameter.examples).sort(compareStrings)) {
      const example = parameter.examples[name];
      if (
        !record(example) ||
        !only(example, ['value']) ||
        !Object.hasOwn(example, 'value') ||
        !add(`parameter:examples:${name}`, example.value)
      )
        return null;
    }
  }
  const itemType = schema.items.type;
  for (const example of result.values()) {
    if (
      example.values.some(
        (v) =>
          (itemType === 'string' && typeof v !== 'string') ||
          ((itemType === 'number' || itemType === 'integer') && typeof v !== 'number') ||
          (itemType === 'integer' && typeof v === 'number' && !Number.isSafeInteger(v)) ||
          (itemType === 'boolean' && typeof v !== 'boolean'),
      )
    )
      return null;
    if (
      (schema.minItems !== undefined && example.values.length < (schema.minItems as number)) ||
      (schema.maxItems !== undefined && example.values.length > (schema.maxItems as number))
    )
      return null;
  }
  return result;
}
function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const raw of value) {
    if (
      !record(raw) ||
      !only(raw, ['name', 'in', 'required', 'schema', 'example', 'examples']) ||
      typeof raw.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(raw.name) ||
      !['query', 'header', 'path', 'cookie'].includes(String(raw.in)) ||
      (raw.required !== undefined && typeof raw.required !== 'boolean') ||
      (raw.in === 'path' && raw.required !== true)
    )
      return null;
    const location = raw.in as string;
    const nameKey = location === 'header' ? raw.name.toLowerCase() : raw.name;
    const key = JSON.stringify([location, nameKey]);
    if (result.has(key)) return null;
    const examples = parseExamples(raw);
    if (!examples) return null;
    result.set(key, { name: raw.name, location, examples });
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
        (op.responses !== undefined && !record(op.responses))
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
function inconclusive() {
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
function same(a: readonly Scalar[], b: readonly Scalar[]): boolean {
  return a.length === b.length && a.every((value, i) => typedKey(value) === typedKey(b[i]!));
}
function pairs(values: readonly Scalar[]): [number, number][] {
  const first = new Map<string, number>();
  const result: [number, number][] = [];
  values.forEach((value, index) => {
    const key = typedKey(value);
    const previous = first.get(key);
    if (previous === undefined) first.set(key, index);
    else result.push([previous, index]);
  });
  return result.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
/** Reports unchanged retained scalar array examples that become invalid under uniqueItems. */
export function compareOpenApiParameterExampleUnique(before: unknown, after: unknown) {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const current = newOperations.get(opKey);
    if (!current) continue;
    for (const [key, oldParameter] of [...oldOperation.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const parameter = current.parameters.get(key);
      if (!parameter) continue;
      for (const [id, oldExample] of [...oldParameter.examples].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const next = parameter.examples.get(id);
        if (
          !next ||
          oldExample.uniqueItems ||
          !next.uniqueItems ||
          !same(oldExample.values, next.values)
        )
          continue;
        const duplicateIndices = pairs(oldExample.values);
        if (duplicateIndices.length)
          diagnostics.push({
            code: 'parameter-example-duplicates-with-unique-items',
            path: current.path,
            method: current.method,
            parameter: { name: parameter.name, in: parameter.location },
            example: id,
            duplicateIndices,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
