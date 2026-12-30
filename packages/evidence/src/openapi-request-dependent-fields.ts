/** A bounded comparison of explicit dependentRequired rules on JSON request objects. */
export const OPENAPI_REQUEST_DEPENDENT_FIELDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Rule = { trigger: string; companion: string };
type Shape = {
  path: string;
  method: Method;
  mediaType: string;
  required: ReadonlySet<string>;
  rules: readonly Rule[];
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-dependent-required-request-field';
      path: string;
      method: Method;
      mediaType: string;
      trigger: string;
      companion: string;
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
function jsonMediaType(value: string): boolean {
  return /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;.*)?$/i.test(value);
}
function schemaShape(
  value: unknown,
  path: string,
  method: Method,
  mediaType: string,
): Shape | null | undefined {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'dependentRequired']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return undefined;
  const properties = Object.keys(value.properties);
  const declared = new Set(properties);
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return undefined;
    for (const name of value.required) {
      if (typeof name !== 'string' || !declared.has(name) || required.has(name)) return undefined;
      required.add(name);
    }
  }
  const rules: Rule[] = [];
  if (value.dependentRequired !== undefined) {
    if (!record(value.dependentRequired)) return undefined;
    for (const trigger of Object.keys(value.dependentRequired).sort()) {
      const companions = value.dependentRequired[trigger];
      if (!declared.has(trigger) || !Array.isArray(companions)) return undefined;
      const seen = new Set<string>();
      for (const companion of companions) {
        if (
          typeof companion !== 'string' ||
          !declared.has(companion) ||
          seen.has(companion) ||
          companion === trigger
        )
          return undefined;
        seen.add(companion);
        rules.push({ trigger, companion });
      }
    }
  }
  return { path, method, mediaType, required, rules };
}
function extract(value: unknown): Map<string, Shape> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    (value.openapi !== '3.1.0' && !/^3\.1\.\d+$/.test(String(value.openapi))) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Shape>();
  for (const path of Object.keys(value.paths).sort()) {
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
        (op.operationId !== undefined && typeof op.operationId !== 'string')
      )
        return null;
      if (op.requestBody === undefined) continue;
      const body = op.requestBody;
      if (
        !record(body) ||
        !only(body, ['description', 'required', 'content']) ||
        !record(body.content) ||
        (body.description !== undefined && typeof body.description !== 'string') ||
        (body.required !== undefined && typeof body.required !== 'boolean')
      )
        return null;
      for (const mediaType of Object.keys(body.content).sort()) {
        if (!jsonMediaType(mediaType)) continue;
        const media = body.content[mediaType];
        if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
          return null;
        const shape = schemaShape(media.schema, path, method, mediaType);
        if (shape === undefined) return null;
        if (shape !== null) result.set(JSON.stringify([path, method, mediaType]), shape);
      }
    }
  }
  return result;
}
function entails(shape: Shape, trigger: string, companion: string, excluded?: Rule): boolean {
  if (shape.required.has(companion)) return true;
  const seen = new Set<string>([trigger]);
  const pending = [trigger];
  while (pending.length) {
    const current = pending.pop()!;
    for (const rule of shape.rules) {
      if (rule === excluded || rule.trigger !== current) continue;
      if (rule.companion === companion) return true;
      if (!seen.has(rule.companion)) {
        seen.add(rule.companion);
        pending.push(rule.companion);
      }
    }
  }
  return false;
}

/** Reports newly enforced field pairs on retained operation and JSON media type shapes. */
export function compareOpenApiRequestDependentFields(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_DEPENDENT_FIELDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldShapes = extract(before);
  const newShapes = extract(after);
  if (!oldShapes || !newShapes)
    return {
      validatorVersion: OPENAPI_REQUEST_DEPENDENT_FIELDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, current] of newShapes) {
    const old = oldShapes.get(key);
    if (!old) continue;
    for (const rule of current.rules) {
      if (entails(current, rule.trigger, rule.companion, rule)) continue;
      if (entails(old, rule.trigger, rule.companion)) continue;
      diagnostics.push({
        code: 'new-dependent-required-request-field',
        path: current.path,
        method: current.method,
        mediaType: current.mediaType,
        trigger: rule.trigger,
        companion: rule.companion,
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    validatorVersion: OPENAPI_REQUEST_DEPENDENT_FIELDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
