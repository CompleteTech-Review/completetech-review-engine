/** Offline comparison of retained form-body array serialization settings. */
export const OPENAPI_ENCODING_STYLE_DRIFT_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Setting = { style: 'form'; explode: boolean; mode: 'repeated' | 'joined' };
type Operation = { path: string; method: Method; properties: Map<string, Setting | null> };
type Diagnostic = {
  code: 'form-array-serialization-changed';
  path: string;
  method: Method;
  property: string;
  previous: { style: 'form'; explode: boolean; mode: 'repeated' | 'joined' };
  current: { style: 'form'; explode: boolean; mode: 'repeated' | 'joined' };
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
  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (!record(op) || !only(op, ['parameters', 'operationId', 'responses', 'requestBody']))
        return null;
      const body = op.requestBody;
      if (body === undefined) {
        result.set(JSON.stringify([path, method]), { path, method, properties: new Map() });
        continue;
      }
      if (
        !record(body) ||
        !only(body, ['description', 'required', 'content']) ||
        !record(body.content)
      )
        return null;
      const media = body.content['application/x-www-form-urlencoded'];
      const properties = new Map<string, Setting | null>();
      if (media !== undefined) {
        if (
          !record(media) ||
          !only(media, ['schema', 'encoding']) ||
          !record(media.schema) ||
          !only(media.schema, ['type', 'properties']) ||
          media.schema.type !== 'object' ||
          !record(media.schema.properties) ||
          (media.encoding !== undefined && !record(media.encoding))
        )
          return null;
        const encoding = (media.encoding ?? {}) as Record<string, unknown>;
        for (const property of Object.keys(media.schema.properties).sort()) {
          const schema = media.schema.properties[property];
          if (
            !record(schema) ||
            !only(schema, [
              'type',
              'items',
              'description',
              'format',
              'enum',
              'default',
              'nullable',
            ]) ||
            typeof schema.type !== 'string'
          )
            return null;
          if (schema.type !== 'array') {
            properties.set(property, null);
            continue;
          }
          const itemSchema = schema.items;
          if (
            !record(itemSchema) ||
            !only(itemSchema, ['type', 'format', 'enum', 'default', 'nullable']) ||
            typeof itemSchema.type !== 'string'
          )
            return null;
          const entry = encoding[property];
          if (
            entry !== undefined &&
            (!record(entry) ||
              !only(entry, ['style', 'explode', 'allowReserved']) ||
              (entry.explode !== undefined && typeof entry.explode !== 'boolean') ||
              (entry.allowReserved !== undefined && typeof entry.allowReserved !== 'boolean'))
          )
            return null;
          if (entry?.style !== undefined && typeof entry.style !== 'string') return null;
          const style = entry?.style ?? 'form';
          if (style !== 'form') return null;
          const explode = typeof entry?.explode === 'boolean' ? entry.explode : true;
          properties.set(property, {
            style: 'form',
            explode,
            mode: explode ? 'repeated' : 'joined',
          });
        }
        for (const property of Object.keys(encoding))
          if (!Object.hasOwn(media.schema.properties, property)) return null;
      }
      result.set(JSON.stringify([path, method]), { path, method, properties });
    }
  }
  return result;
}
/** Compares only retained inline form-urlencoded object schemas and their array properties. */
export function compareOpenApiEncodingStyleDrift(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_ENCODING_STYLE_DRIFT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly (Diagnostic | { code: 'inconclusive' })[];
} {
  bound(before);
  bound(after);
  const oldOps = extract(before);
  const newOps = extract(after);
  if (!oldOps || !newOps)
    return {
      validatorVersion: OPENAPI_ENCODING_STYLE_DRIFT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of oldOps) {
    const current = newOps.get(key);
    if (!current) continue;
    for (const property of [...oldOp.properties.keys()].sort()) {
      const previous = oldOp.properties.get(property)!;
      const next = current.properties.get(property);
      if (next === undefined) continue;
      if ((previous === null) !== (next === null))
        return {
          validatorVersion: OPENAPI_ENCODING_STYLE_DRIFT_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      if (previous === null || next === null || previous.mode === next.mode) continue;
      diagnostics.push({
        code: 'form-array-serialization-changed',
        path: current.path,
        method: current.method,
        property,
        previous: { style: previous.style, explode: previous.explode, mode: previous.mode },
        current: { style: next.style, explode: next.explode, mode: next.mode },
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_ENCODING_STYLE_DRIFT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
