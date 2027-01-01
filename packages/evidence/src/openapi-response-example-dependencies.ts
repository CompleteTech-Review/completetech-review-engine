/** A narrow offline check for newly unsatisfied dependentRequired constraints on retained JSON examples. */
export const OPENAPI_RESPONSE_EXAMPLE_DEPENDENCIES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Schema = { required: Set<string>; dependentRequired: Map<string, Set<string>> };
type Media = { schema: Schema; examples: Map<string, Record<string, unknown>> };
type Operation = { path: string; method: Method; responses: Map<string, Media> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'missing-dependent-required-response-property';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleName: string;
      trigger: string;
      property: string;
      evidenceLevel: 'static_tool';
    };

function compare(a: string, b: string): number {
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
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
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
function hasUnsupportedSchema(value: Record<string, unknown>): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    if (!record(current)) continue;
    if (['$ref', 'oneOf', 'anyOf', 'allOf', 'not'].some((key) => Object.hasOwn(current, key)))
      return true;
    pending.push(...Object.values(current));
  }
  return false;
}
function stringSet(value: unknown): Set<string> | null {
  if (!Array.isArray(value)) return null;
  const result = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || result.has(item)) return null;
    result.add(item);
  }
  return result;
}
function extractSchema(value: unknown): Schema | null {
  if (
    !record(value) ||
    hasUnsupportedSchema(value) ||
    !only(value, ['type', 'properties', 'required', 'dependentRequired', 'additionalProperties']) ||
    value.type !== 'object'
  )
    return null;
  if (value.properties !== undefined) {
    if (!record(value.properties)) return null;
    for (const property of Object.values(value.properties))
      if (!record(property) || hasUnsupportedSchema(property)) return null;
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
    return null;
  const required = value.required === undefined ? new Set<string>() : stringSet(value.required);
  if (!required) return null;
  const dependentRequired = new Map<string, Set<string>>();
  if (value.dependentRequired !== undefined) {
    if (!record(value.dependentRequired)) return null;
    for (const trigger of Object.keys(value.dependentRequired).sort(compare)) {
      const dependencies = stringSet(value.dependentRequired[trigger]);
      if (!dependencies) return null;
      dependentRequired.set(trigger, dependencies);
    }
  }
  return { required, dependentRequired };
}
function extractExamples(value: unknown): Map<string, Record<string, unknown>> | null {
  const result = new Map<string, Record<string, unknown>>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compare)) {
    const example = value[name];
    if (!record(example)) return null;
    if (Object.hasOwn(example, '$ref') || Object.hasOwn(example, 'externalValue')) continue;
    if (
      !only(example, ['summary', 'description', 'value']) ||
      (example.summary !== undefined && typeof example.summary !== 'string') ||
      (example.description !== undefined && typeof example.description !== 'string')
    )
      return null;
    if (Object.hasOwn(example, 'value')) {
      if (!record(example.value)) return null;
      result.set(name, example.value);
    }
  }
  return result;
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
  for (const path of Object.keys(value.paths).sort(compare)) {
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, Media>();
      for (const status of Object.keys(op.responses).sort(compare)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.headers !== undefined && !record(response.headers)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        if (!status.startsWith('2') || response.content === undefined) continue;
        if (!record(response.content)) return null;
        const mediaSeen = new Set<string>();
        let json: Record<string, unknown> | null = null;
        for (const key of Object.keys(response.content)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
          const canonical = key.toLowerCase();
          if (mediaSeen.has(canonical)) return null;
          mediaSeen.add(canonical);
          const media = response.content[key];
          if (
            !record(media) ||
            !only(media, ['schema', 'example', 'examples', 'encoding']) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          if (canonical === 'application/json') json = media;
        }
        if (!json) continue;
        const schema = extractSchema(json.schema);
        const examples = extractExamples(json.examples);
        if (!schema || !examples) return null;
        responses.set(status, { schema, examples });
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!record(a) || !record(b)) return false;
  const ak = Object.keys(a).sort(compare);
  const bk = Object.keys(b).sort(compare);
  return (
    ak.length === bk.length && ak.every((key, i) => key === bk[i] && equalValue(a[key], b[key]))
  );
}
function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equalValue(v, b[i]))
    );
  return equalJson(a, b);
}
function valid(value: Record<string, unknown>, schema: Schema): boolean {
  if ([...schema.required].some((key) => !Object.hasOwn(value, key))) return false;
  for (const [trigger, dependencies] of schema.dependentRequired)
    if (
      Object.hasOwn(value, trigger) &&
      [...dependencies].some((key) => !Object.hasOwn(value, key))
    )
      return false;
  return true;
}
function inconclusive() {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_DEPENDENCIES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
/** Compares retained unchanged named JSON response examples against supported object dependencies; performs no I/O or parsing. */
export function compareOpenApiResponseExampleDependencies(before: unknown, after: unknown) {
  bound(before);
  bound(after);
  const oldOps = extract(before);
  const newOps = extract(after);
  if (!oldOps || !newOps) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of oldOps) {
    const newOp = newOps.get(key);
    if (!newOp) continue;
    for (const [status, oldMedia] of oldOp.responses) {
      const newMedia = newOp.responses.get(status);
      if (!newMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const current = newMedia.examples.get(exampleName);
        if (!current || !equalJson(oldExample, current) || !valid(oldExample, oldMedia.schema))
          continue;
        for (const [trigger, dependencies] of newMedia.schema.dependentRequired) {
          if (!Object.hasOwn(current, trigger)) continue;
          for (const property of dependencies) {
            if (Object.hasOwn(current, property)) continue;
            if (oldMedia.schema.dependentRequired.get(trigger)?.has(property)) continue;
            diagnostics.push({
              code: 'missing-dependent-required-response-property',
              path: oldOp.path,
              method: oldOp.method,
              status,
              mediaType: 'application/json',
              exampleName,
              trigger,
              property,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive'
      ? -1
      : b.code === 'inconclusive'
        ? 1
        : compare(a.path, b.path) ||
          compare(a.method, b.method) ||
          compare(a.status, b.status) ||
          compare(a.exampleName, b.exampleName) ||
          compare(a.trigger, b.trigger) ||
          compare(a.property, b.property),
  );
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_DEPENDENCIES_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
