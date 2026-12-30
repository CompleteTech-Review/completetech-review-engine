/** A bounded comparison of positional primitive constraints on OpenAPI 3.1 request arrays. */
export const OPENAPI_REQUEST_TUPLE_PREFIX_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = 'array' | 'boolean' | 'integer' | 'null' | 'number' | 'object' | 'string';
type Position = ReadonlySet<Primitive> | null;
type Tuple = { min: number; max: number; prefix: Position[]; items: Position | false };
type Operation = { path: string; method: Method; media: Map<string, Tuple> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'narrowed-request-tuple-position';
      path: string;
      method: Method;
      mediaType: string;
      position: number;
      removedTypes: readonly Primitive[];
      witnessLength: number;
      evidenceLevel: 'static_tool';
    };
const primitiveTypes = new Set<Primitive>([
  'array',
  'boolean',
  'integer',
  'null',
  'number',
  'object',
  'string',
]);
const composition = [
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
] as const;
function record(v: unknown): v is Record<string, unknown> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
  );
}
function bound(v: unknown): void {
  let n = 0;
  const active = new Set<object>();
  function visit(x: unknown, depth: number): void {
    if (++n > 20000 || depth > 12) throw new Error('invalid or oversized input');
    if (typeof x === 'string') {
      if (x.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (x === null || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)))
      return;
    if ((!record(x) && !Array.isArray(x)) || active.has(x))
      throw new Error('invalid or oversized input');
    active.add(x);
    const keys = Object.keys(x);
    if (keys.length > 1000 || (Array.isArray(x) && (x.length > 1000 || keys.length !== x.length)))
      throw new Error('invalid or oversized input');
    for (const k of keys) {
      if (k.length > 512) throw new Error('invalid or oversized input');
      visit((x as Record<string, unknown>)[k], depth + 1);
    }
    active.delete(x);
  }
  visit(v, 0);
}
function only(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).every((k) => keys.includes(k));
}
function schemaType(v: unknown): Position | false | undefined {
  if (v === true) return null;
  if (v === false) return false;
  if (!record(v) || composition.some((k) => Object.hasOwn(v, k))) return undefined;
  if (!only(v, ['type']) || typeof v.type !== 'string' || !primitiveTypes.has(v.type as Primitive))
    return undefined;
  return new Set([v.type as Primitive]);
}
function int(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 1000;
}
function tuple(v: unknown): Tuple | null | undefined {
  if (!record(v) || composition.some((k) => Object.hasOwn(v, k))) return undefined;
  if (v.type !== 'array') return null;
  if (!only(v, ['type', 'prefixItems', 'items', 'minItems', 'maxItems'])) return undefined;
  if (
    (v.minItems !== undefined && !int(v.minItems)) ||
    (v.maxItems !== undefined && !int(v.maxItems)) ||
    (v.minItems !== undefined && v.maxItems !== undefined && v.minItems > v.maxItems)
  )
    return undefined;
  const prefix: Position[] = [];
  if (v.prefixItems !== undefined) {
    if (!Array.isArray(v.prefixItems)) return undefined;
    for (const item of v.prefixItems) {
      const parsed = schemaType(item);
      if (parsed === undefined || parsed === false) return undefined;
      prefix.push(parsed);
    }
  }
  let items: Position | false = null;
  if (v.items !== undefined) {
    const parsed = schemaType(v.items);
    if (parsed === undefined) return undefined;
    items = parsed;
  }
  const min = (v.minItems as number | undefined) ?? 0;
  const max = (v.maxItems as number | undefined) ?? 1000;
  return { min, max, prefix, items };
}
function schemaAt(t: Tuple, i: number): Position | false {
  return i < t.prefix.length ? t.prefix[i]! : t.items;
}
function operations(doc: unknown): Map<string, Operation> | null {
  if (
    !record(doc) ||
    !only(doc, ['openapi', 'info', 'paths']) ||
    typeof doc.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(doc.openapi) ||
    !record(doc.paths) ||
    (doc.info !== undefined && !record(doc.info))
  )
    return null;
  const out = new Map<string, Operation>();
  for (const path of Object.keys(doc.paths).sort()) {
    const item = doc.paths[path];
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
        (op.responses !== undefined && !record(op.responses))
      )
        return null;
      const mediaMap = new Map<string, Tuple>();
      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          !record(body.content)
        )
          return null;
        const seen = new Set<string>();
        for (const media of Object.keys(body.content)) {
          const canonical = media.toLowerCase();
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(media) || seen.has(canonical))
            return null;
          seen.add(canonical);
          const entry = body.content[media];
          if (!record(entry) || !only(entry, ['schema'])) return null;
          if (entry.schema === undefined) continue;
          const parsed = tuple(entry.schema);
          if (parsed === undefined) return null;
          if (parsed) mediaMap.set(canonical, parsed);
        }
      }
      out.set(JSON.stringify([path, method]), { path, method, media: mediaMap });
    }
  }
  return out;
}
function allowed(t: Tuple, i: number): Position | false {
  const current = schemaAt(t, i);
  if (current === false) return false;
  return current ?? null;
}
function members(types: Position): Primitive[] {
  return types ? [...types].sort() : [...primitiveTypes].sort();
}
function narrow(old: Position, next: Position): Primitive[] {
  const a = members(old);
  const b = new Set(members(next));
  return a.filter((t) => !b.has(t) && !(t === 'integer' && b.has('number')));
}
function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_TUPLE_PREFIX_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_TUPLE_PREFIX_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports concrete primitive restrictions added to reachable positions in retained JSON request tuples. */
export function compareOpenApiRequestTuplePrefix(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_TUPLE_PREFIX_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOps = operations(before);
  const newOps = operations(after);
  if (!oldOps || !newOps) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of oldOps) {
    const newOp = newOps.get(key);
    if (!newOp) continue;
    for (const [mediaType, next] of newOp.media) {
      const old = oldOp.media.get(mediaType);
      if (!old) continue;
      for (let i = 0; i < next.prefix.length; i++) {
        const prior = allowed(old, i);
        const current = allowed(next, i);
        if (prior === false || current === false) continue;
        const removedTypes = narrow(prior, current);
        if (!removedTypes.length) continue;
        const witnessLength = Math.max(old.min, next.min, i + 1);
        if (witnessLength > old.max || witnessLength > next.max) continue;
        diagnostics.push({
          code: 'narrowed-request-tuple-position',
          path: oldOp.path,
          method: oldOp.method,
          mediaType,
          position: i,
          removedTypes,
          witnessLength,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_TUPLE_PREFIX_VERSION,
    status: 'complete',
    diagnostics,
  };
}
