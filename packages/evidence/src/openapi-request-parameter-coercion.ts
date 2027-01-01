/** A bounded comparison of explicit numeric request parameter domains. */
export const OPENAPI_REQUEST_PARAMETER_COERCION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type NumericType = 'number' | 'integer';
type Range = { minimum: number; maximum: number };
type Parameter = { name: string; in: Location; type: NumericType | null; range: Range | null };
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-numeric-bounds';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      oldRange: Range;
      newRange: Range;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'lost-noninteger';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      example: number;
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
function only(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).every((k) => keys.includes(k));
}
function parseSchema(v: unknown): Pick<Parameter, 'type' | 'range'> {
  if (!record(v) || !only(v, ['type', 'minimum', 'maximum'])) return { type: null, range: null };
  const type = v.type === 'number' || v.type === 'integer' ? v.type : null;
  if (
    !type ||
    !Number.isSafeInteger(v.minimum) ||
    !Number.isSafeInteger(v.maximum) ||
    (v.minimum as number) > (v.maximum as number)
  )
    return { type: null, range: null };
  return { type, range: { minimum: v.minimum as number, maximum: v.maximum as number } };
}
function params(v: unknown): Map<string, Parameter> | null {
  if (v === undefined) return new Map();
  if (!Array.isArray(v)) return null;
  const out = new Map<string, Parameter>();
  for (const p of v) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema']) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true) ||
      !record(p.schema)
    )
      return null;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const parsed = parseSchema(p.schema);
    const item: Parameter = { name: p.name, in: p.in as Location, ...parsed };
    const key = JSON.stringify([item.in, nameKey]);
    if (out.has(key)) return null;
    out.set(key, item);
  }
  return out;
}
function extract(v: unknown): Map<string, Operation> | null {
  if (
    !record(v) ||
    !only(v, ['openapi', 'info', 'paths']) ||
    (v.info !== undefined && !record(v.info)) ||
    typeof v.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(v.openapi) ||
    !record(v.paths)
  )
    return null;
  const out = new Map<string, Operation>();
  for (const path of Object.keys(v.paths).sort(cmp)) {
    const item = v.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    const inherited = params(item.parameters);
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
      const local = params(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, p] of local) effective.set(key, p);
      out.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return out;
}
function inconclusive() {
  return {
    validatorVersion: OPENAPI_REQUEST_PARAMETER_COERCION_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
function fractional(min: number, max: number): number | null {
  // Pick a midpoint in a unit interval; safe integer endpoints keep this arithmetic exact.
  if (min < max) {
    const candidates = [min + 0.5, min + 1.5, max - 0.5];
    return (
      candidates.find((value) => value > min && value < max && !Number.isInteger(value)) ?? null
    );
  }
  return null;
}
/** Compare bounded numeric domains for retained request parameters in decoded OpenAPI documents. */
export function compareOpenApiRequestParameterCoercion(before: unknown, after: unknown) {
  bound(before);
  bound(after);
  const oldOps = extract(before);
  const newOps = extract(after);
  if (!oldOps || !newOps) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOp] of [...oldOps].sort(([a], [b]) => cmp(a, b))) {
    const newOp = newOps.get(opKey);
    if (!newOp) continue;
    for (const [key, oldP] of [...oldOp.parameters].sort(([a], [b]) => cmp(a, b))) {
      const newP = newOp.parameters.get(key);
      if (!newP) continue;
      if (!oldP.type || !oldP.range || !newP.type || !newP.range) return inconclusive();
      const identity = {
        path: newOp.path,
        method: newOp.method,
        parameter: { name: newP.name, in: newP.in },
        evidenceLevel: 'static_tool' as const,
      };
      if (oldP.range.minimum !== newP.range.minimum || oldP.range.maximum !== newP.range.maximum)
        diagnostics.push({
          code: 'changed-numeric-bounds',
          ...identity,
          oldRange: oldP.range,
          newRange: newP.range,
        });
      if (oldP.type === 'number' && newP.type === 'integer') {
        const min = Math.max(oldP.range.minimum, newP.range.minimum);
        const max = Math.min(oldP.range.maximum, newP.range.maximum);
        const example = fractional(min, max);
        if (example !== null) diagnostics.push({ code: 'lost-noninteger', ...identity, example });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_PARAMETER_COERCION_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
