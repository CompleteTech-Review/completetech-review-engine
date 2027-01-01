/** Bounded comparison of positional guarantees in inline OpenAPI JSON response tuples. */
export const OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = 'string' | 'integer' | 'number' | 'boolean';
type Constraint = { key: string; value: unknown };
type Item = { type: Primitive; constraints: readonly Constraint[] };
type Tuple = { prefixItems: readonly Item[]; minItems: number; items: Item | true | false };
type Operation = {
  path: string;
  method: Method;
  responses: Map<string, Map<string, Tuple | null>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-response-tuple-position';
      path: string;
      method: Method;
      status: string;
      index: number;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'widened-response-tuple-type';
      path: string;
      method: Method;
      status: string;
      index: number;
      beforeType: Primitive;
      afterType: Primitive;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'lost-response-tuple-constraint';
      path: string;
      method: Method;
      status: string;
      index: number;
      constraint: string;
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
function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

const CONSTRAINTS = [
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'enum',
  'const',
  'pattern',
  'format',
] as const;
function item(value: unknown): Item | null {
  if (
    !record(value) ||
    !only(value, ['type', ...CONSTRAINTS]) ||
    !['string', 'integer', 'number', 'boolean'].includes(String(value.type))
  )
    return null;
  for (const key of CONSTRAINTS) {
    if (!Object.hasOwn(value, key)) continue;
    const constraint = value[key];
    if (
      (key === 'minLength' || key === 'maxLength') &&
      (!Number.isSafeInteger(constraint) || (constraint as number) < 0)
    )
      return null;
    if (
      ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].includes(key) &&
      (typeof constraint !== 'number' || !Number.isFinite(constraint))
    )
      return null;
    if ((key === 'pattern' || key === 'format') && typeof constraint !== 'string') return null;
    if (key === 'enum' && (!Array.isArray(constraint) || constraint.length === 0)) return null;
  }
  return {
    type: value.type as Primitive,
    constraints: CONSTRAINTS.filter((key) => Object.hasOwn(value, key)).map((key) => ({
      key,
      value: value[key],
    })),
  };
}
function tuple(value: unknown): Tuple | null {
  if (
    !record(value) ||
    !only(value, ['type', 'prefixItems', 'minItems', 'items']) ||
    value.type !== 'array' ||
    !Array.isArray(value.prefixItems) ||
    value.prefixItems.length === 0 ||
    !Number.isSafeInteger(value.minItems) ||
    (value.minItems as number) < 0 ||
    (value.minItems as number) > 1000 ||
    (value.items !== true && value.items !== false && !record(value.items))
  )
    return null;
  const prefix: Item[] = [];
  for (const schema of value.prefixItems) {
    const parsed = item(schema);
    if (!parsed) return null;
    prefix.push(parsed);
  }
  const tail = value.items === true || value.items === false ? value.items : item(value.items);
  if (tail === null || (tail === false && (value.minItems as number) > prefix.length)) return null;
  return { prefixItems: prefix, minItems: value.minItems as number, items: tail };
}
function responseSchema(value: unknown): Tuple | null {
  if (!record(value) || !only(value, ['schema', 'example', 'examples', 'encoding'])) return null;
  if (record(value.schema) && value.schema.type === 'array') return tuple(value.schema);
  const parsed = tuple(value.schema);
  return parsed;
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
    const pathItem = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(pathItem) ||
      !only(pathItem, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      const op = pathItem[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, Map<string, Tuple | null>>();
      for (const status of Object.keys(op.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        if (response.content === undefined) {
          responses.set(status, new Map());
          continue;
        }
        if (!record(response.content)) return null;
        const mediaSchemas = new Map<string, Tuple | null>();
        for (const mediaType of Object.keys(response.content).sort(compareStrings)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (mediaSchemas.has(canonical)) return null;
          const media = response.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          const parsed = responseSchema(media);
          if (record(media.schema) && media.schema.type === 'array' && !parsed) return null;
          mediaSchemas.set(canonical, parsed);
        }
        responses.set(status, mediaSchemas);
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}
function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function effective(oldTuple: Tuple, current: Tuple, index: number): Item | null {
  if (index >= current.minItems) return null;
  if (index < current.prefixItems.length) return current.prefixItems[index]!;
  return current.items === true || current.items === false ? null : current.items;
}
function typeWidens(before: Primitive, after: Primitive): boolean {
  return before !== after && before === 'integer' && after === 'number';
}

/** Compares retained operations, statuses and media types for response tuple widening. */
export function compareOpenApiResponseTupleWidening(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldMedia] of [...oldOp.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newMedia = current.responses.get(status);
      if (!newMedia) continue;
      for (const [media, oldTuple] of [...oldMedia].sort(([a], [b]) => compareStrings(a, b))) {
        const newTuple = newMedia.get(media);
        if (!oldTuple || !newTuple) continue;
        for (let index = 0; index < oldTuple.minItems; index++) {
          const oldItem = oldTuple.prefixItems[index];
          if (!oldItem) return inconclusive();
          const newItem = effective(oldTuple, newTuple, index);
          if (!newItem) {
            diagnostics.push({
              code: 'lost-response-tuple-position',
              path: oldOp.path,
              method: oldOp.method,
              status,
              index,
              evidenceLevel: 'static_tool',
            });
            continue;
          }
          if (typeWidens(oldItem.type, newItem.type))
            diagnostics.push({
              code: 'widened-response-tuple-type',
              path: oldOp.path,
              method: oldOp.method,
              status,
              index,
              beforeType: oldItem.type,
              afterType: newItem.type,
              evidenceLevel: 'static_tool',
            });
          for (const constraint of oldItem.constraints) {
            const retained = newItem.constraints.find((entry) => entry.key === constraint.key);
            if (!retained || !same(constraint.value, retained.value))
              diagnostics.push({
                code: 'lost-response-tuple-constraint',
                path: oldOp.path,
                method: oldOp.method,
                status,
                index,
                constraint: constraint.key,
                evidenceLevel: 'static_tool',
              });
          }
        }
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (!('index' in a)) return -1;
    if (!('index' in b)) return 1;
    return (
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.status, b.status) ||
      a.index - b.index ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
