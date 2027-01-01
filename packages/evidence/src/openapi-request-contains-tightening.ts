/** A narrow comparison of simple contains constraints on retained OpenAPI 3.1 JSON array requests. */
export const OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitiveTypes = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const nonArrayTypes = new Set(['object', ...primitiveTypes]);
const maxDiagnostics = 200;

type Method = (typeof methods)[number];
type PrimitiveType = (typeof primitiveTypes)[number];
type Interval = { min: number; max: number | null };
type ArraySchema = {
  minItems: number;
  maxItems: number | null;
  uniqueItems: boolean;
  itemsType: PrimitiveType | null;
  contains: {
    type: PrimitiveType;
    minContains: number;
    maxContains: number | null;
  } | null;
};
type Operation = { path: string; method: Method; schema: ArraySchema | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-mandatory-contains' | 'raised-min-contains' | 'reduced-max-contains';
      path: string;
      method: Method;
      mediaType: 'application/json';
      matcherType: PrimitiveType;
      beforeInterval: Interval;
      afterInterval: Interval;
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

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validNonNegInt(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPrimitiveType(value: unknown): value is PrimitiveType {
  return typeof value === 'string' && (primitiveTypes as readonly string[]).includes(value);
}

function uniqueCap(matcherType: PrimitiveType, uniqueItems: boolean): number | null {
  if (!uniqueItems) return null;
  if (matcherType === 'null') return 1;
  if (matcherType === 'boolean') return 2;
  return null;
}

function minOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function hasFeasibleNonmatching(
  itemsType: PrimitiveType | null,
  matcherType: PrimitiveType,
): boolean {
  if (itemsType === null) return true;
  // Only allow integer matching inside number items; same, subset or disjoint intersections are rejected.
  return itemsType === 'number' && matcherType === 'integer';
}

function effectiveInterval(schema: ArraySchema, matcherType: PrimitiveType): Interval | null {
  const rawMin = schema.contains ? schema.contains.minContains : 0;
  const rawMax = schema.contains ? schema.contains.maxContains : null;
  const cap = minOf(schema.maxItems, uniqueCap(matcherType, schema.uniqueItems));
  const max = minOf(rawMax, cap);
  if (max !== null && rawMin > max) return null;
  return { min: rawMin, max };
}

function parseSimpleTypeSchema(value: unknown): PrimitiveType | undefined {
  if (
    !record(value) ||
    !only(value, ['type', 'title', 'description', 'default', 'examples', 'deprecated'])
  )
    return undefined;
  if (!isPrimitiveType(value.type)) return undefined;
  return value.type;
}

function parseArraySchema(value: unknown): ArraySchema | null | undefined {
  if (!record(value)) return undefined;
  if (typeof value.type !== 'string') return undefined;
  if (value.type !== 'array') {
    if (nonArrayTypes.has(value.type)) return null;
    return undefined;
  }
  const allowed = [
    'type',
    'contains',
    'minContains',
    'maxContains',
    'minItems',
    'maxItems',
    'uniqueItems',
    'items',
    'title',
    'description',
    'default',
    'examples',
    'deprecated',
    'readOnly',
    'writeOnly',
  ];
  if (!only(value, allowed)) return undefined;
  if (
    (value.minItems !== undefined && !validNonNegInt(value.minItems)) ||
    (value.maxItems !== undefined && !validNonNegInt(value.maxItems)) ||
    (value.minContains !== undefined && !validNonNegInt(value.minContains)) ||
    (value.maxContains !== undefined && !validNonNegInt(value.maxContains)) ||
    (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean')
  )
    return undefined;

  const minItems = (value.minItems as number | undefined) ?? 0;
  const maxItems = (value.maxItems as number | undefined) ?? null;
  if (maxItems !== null && minItems > maxItems) return undefined;

  let itemsType: PrimitiveType | null = null;
  if (value.items !== undefined) {
    const parsedItems = parseSimpleTypeSchema(value.items);
    if (!parsedItems) return undefined;
    itemsType = parsedItems;
  }

  let contains: ArraySchema['contains'] = null;
  if (value.contains !== undefined) {
    const matcherType = parseSimpleTypeSchema(value.contains);
    if (!matcherType) return undefined;
    if (!hasFeasibleNonmatching(itemsType, matcherType)) return undefined;
    const minContains = (value.minContains as number | undefined) ?? 1;
    const maxContains = (value.maxContains as number | undefined) ?? null;
    if (maxContains !== null && minContains > maxContains) return undefined;
    contains = { type: matcherType, minContains, maxContains };
  }

  const parsed: ArraySchema = {
    minItems,
    maxItems,
    uniqueItems: value.uniqueItems === true,
    itemsType,
    contains,
  };
  if (contains && effectiveInterval(parsed, contains.type) === null) return undefined;
  return parsed;
}

function requestArraySchema(value: unknown): ArraySchema | null | undefined {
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
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  return parseArraySchema(media.schema);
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
      const schema = requestArraySchema(op.requestBody);
      if (schema === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, schema });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION as typeof OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares simple contains match-count intervals on retained OpenAPI 3.1 JSON array requests. */
export function compareOpenApiRequestContainsTightening(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  const operations = [...oldOperations].sort(([, a], [, b]) => {
    const byPath = compareStrings(a.path, b.path);
    return byPath !== 0 ? byPath : compareStrings(a.method, b.method);
  });
  for (const [key, oldOp] of operations) {
    const newOp = newOperations.get(key);
    if (!newOp || !oldOp.schema || !newOp.schema) continue;
    const oldContains = oldOp.schema.contains;
    const newContains = newOp.schema.contains;

    // Removal or absence of contains cannot tighten match-count rules.
    if (!newContains) continue;
    if (oldContains && oldContains.type !== newContains.type) return inconclusive();

    const matcherType = newContains.type;
    const beforeInterval = effectiveInterval(oldOp.schema, matcherType);
    const afterInterval = effectiveInterval(newOp.schema, matcherType);
    if (!beforeInterval || !afterInterval) return inconclusive();

    if (afterInterval.min > beforeInterval.min) {
      diagnostics.push({
        code: oldContains ? 'raised-min-contains' : 'new-mandatory-contains',
        path: newOp.path,
        method: newOp.method,
        mediaType: 'application/json',
        matcherType,
        beforeInterval,
        afterInterval,
        evidenceLevel: 'static_tool',
      });
    }
    if (
      newContains.maxContains !== null &&
      (beforeInterval.max === null || newContains.maxContains < beforeInterval.max)
    ) {
      diagnostics.push({
        code: 'reduced-max-contains',
        path: newOp.path,
        method: newOp.method,
        mediaType: 'application/json',
        matcherType,
        beforeInterval,
        afterInterval,
        evidenceLevel: 'static_tool',
      });
    }
    if (diagnostics.length > maxDiagnostics) return inconclusive();
  }

  return {
    validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
