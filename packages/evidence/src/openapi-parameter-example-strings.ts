/** A narrow offline comparison of retained inline OpenAPI parameter string examples and length bounds. */
export const OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bound = { minLength: number; maxLength: number | null };
type Parameter = {
  name: string;
  location: string;
  bounds: Bound | null;
  examples: Map<string, string>;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-example-min-length';
      path: string;
      method: Method;
      parameter: string;
      location: string;
      exampleName: string;
      observedLength: number;
      bound: number;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'parameter-example-max-length';
      path: string;
      method: Method;
      parameter: string;
      location: string;
      exampleName: string;
      observedLength: number;
      bound: number;
      evidenceLevel: 'static_tool';
    };

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function record(v: unknown): v is Record<string, unknown> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
  );
}
function boundInput(value: unknown): void {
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
function only(v: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(v).every((k) => allowed.includes(k));
}
function validLimit(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}
function identity(name: string, location: string): string {
  return JSON.stringify([
    location === 'header' ? location : location,
    location === 'header' ? name.toLowerCase() : name,
  ]);
}
function extractExamples(p: Record<string, unknown>): Map<string, string> | null {
  const result = new Map<string, string>();
  if (p.example !== undefined) {
    if (typeof p.example !== 'string') return null;
    result.set('example', p.example);
  }
  if (p.examples !== undefined) {
    if (!record(p.examples) || p.example !== undefined) return null;
    for (const name of Object.keys(p.examples).sort(cmp)) {
      const item = p.examples[name];
      if (!record(item)) return null;
      if ('$ref' in item || 'externalValue' in item) {
        if (!only(item, ['$ref']) && !only(item, ['externalValue'])) return null;
        continue;
      }
      if (
        !only(item, ['summary', 'description', 'value']) ||
        typeof item.value !== 'string' ||
        (item.summary !== undefined && typeof item.summary !== 'string') ||
        (item.description !== undefined && typeof item.description !== 'string')
      )
        return null;
      result.set(name, item.value);
    }
  }
  return result;
}
function parseParameter(v: unknown): Parameter | null {
  if (
    !record(v) ||
    !only(v, [
      'name',
      'in',
      'description',
      'required',
      'deprecated',
      'schema',
      'example',
      'examples',
    ]) ||
    typeof v.name !== 'string' ||
    !['query', 'header', 'path', 'cookie'].includes(String(v.in)) ||
    (v.description !== undefined && typeof v.description !== 'string') ||
    (v.required !== undefined && typeof v.required !== 'boolean') ||
    (v.deprecated !== undefined && typeof v.deprecated !== 'boolean')
  )
    return null;
  let bounds: Bound | null = null;
  if (v.schema !== undefined) {
    if (
      !record(v.schema) ||
      !only(v.schema, ['type', 'minLength', 'maxLength']) ||
      v.schema.type !== 'string' ||
      (v.schema.minLength !== undefined && !validLimit(v.schema.minLength)) ||
      (v.schema.maxLength !== undefined && !validLimit(v.schema.maxLength))
    )
      return null;
    const minLength = (v.schema.minLength as number | undefined) ?? 0;
    const maxLength = (v.schema.maxLength as number | undefined) ?? null;
    if (maxLength !== null && minLength > maxLength) return null;
    bounds = { minLength, maxLength };
  }
  const examples = extractExamples(v);
  if (!examples) return null;
  return { name: v.name, location: v.in as string, bounds, examples };
}
function mergeParams(pathParams: unknown, operationParams: unknown): Map<string, Parameter> | null {
  const result = new Map<string, Parameter>();
  for (const list of [pathParams, operationParams]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) return null;
    const seen = new Set<string>();
    for (const raw of list) {
      const p = parseParameter(raw);
      if (!p) return null;
      const key = identity(p.name, p.location);
      if (seen.has(key)) return null;
      seen.add(key);
      result.set(key, p);
    }
  }
  return result;
}
function extract(doc: unknown): Map<string, Operation> | null {
  if (
    !record(doc) ||
    !only(doc, ['openapi', 'info', 'paths']) ||
    typeof doc.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(doc.openapi) ||
    !record(doc.paths) ||
    (doc.info !== undefined && !record(doc.info))
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(doc.paths).sort(cmp)) {
    const item = doc.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    if (item.parameters !== undefined && !Array.isArray(item.parameters)) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        (op.responses !== undefined && !record(op.responses))
      )
        return null;
      const parameters = mergeParams(item.parameters, op.parameters);
      if (!parameters) return null;
      result.set(JSON.stringify([path, method]), { path, method, parameters });
    }
  }
  return result;
}
function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION as typeof OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
function length(value: string): number {
  return Array.from(value).length;
}

/** Compare retained inline string parameter examples against newly tightened string length bounds. */
export function compareOpenApiParameterExampleStrings(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOps = extract(before);
  const newOps = extract(after);
  if (!oldOps || !newOps) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOp] of [...oldOps].sort(([a], [b]) => cmp(a, b))) {
    const current = newOps.get(opKey);
    if (!current) continue;
    for (const [key, oldP] of [...oldOp.parameters].sort(([a], [b]) => cmp(a, b))) {
      const p = current.parameters.get(key);
      if (!p || !oldP.bounds || !p.bounds) continue;
      for (const [name, oldValue] of [...oldP.examples].sort(([a], [b]) => cmp(a, b))) {
        const value = p.examples.get(name);
        if (value === undefined) continue;
        const observedLength = length(value);
        const oldLength = length(oldValue);
        if (
          oldLength >= oldP.bounds.minLength &&
          observedLength < p.bounds.minLength &&
          p.bounds.minLength > oldP.bounds.minLength
        )
          diagnostics.push({
            code: 'parameter-example-min-length',
            path: current.path,
            method: current.method,
            parameter: p.name,
            location: p.location,
            exampleName: name,
            observedLength,
            bound: p.bounds.minLength,
            evidenceLevel: 'static_tool',
          });
        if (
          p.bounds.maxLength !== null &&
          (oldP.bounds.maxLength === null || p.bounds.maxLength < oldP.bounds.maxLength) &&
          oldLength <= (oldP.bounds.maxLength ?? Infinity) &&
          observedLength > p.bounds.maxLength
        )
          diagnostics.push({
            code: 'parameter-example-max-length',
            path: current.path,
            method: current.method,
            parameter: p.name,
            location: p.location,
            exampleName: name,
            observedLength,
            bound: p.bounds.maxLength,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
