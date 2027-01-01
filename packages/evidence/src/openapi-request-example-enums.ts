/** Checks retained labelled inline JSON request examples against explicit property enums. */
export const OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const scalarTypes = ['string', 'integer', 'number', 'boolean', 'null'] as const;
type Method = (typeof methods)[number];
type ScalarType = (typeof scalarTypes)[number];
type EnumSchema = { type: ScalarType; values: ReadonlySet<string> };
type MediaExamples = {
  properties: Map<string, EnumSchema | null>;
  examples: Map<string, Record<string, unknown> | null>;
};
type Operation = { path: string; method: Method; media: Map<string, MediaExamples> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-request-example-enum';
      path: string;
      method: Method;
      mediaType: string;
      exampleName: string;
      property: string;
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
function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function scalarType(value: unknown): value is ScalarType {
  return typeof value === 'string' && (scalarTypes as readonly string[]).includes(value);
}
function scalarKey(value: unknown): string | null {
  if (typeof value === 'string') return `string:${value}`;
  if (typeof value === 'boolean') return `boolean:${value}`;
  if (typeof value === 'number' && Number.isFinite(value))
    return `number:${Object.is(value, -0) ? '0' : value}`;
  if (value === null) return 'null:null';
  return null;
}
function matches(value: unknown, type: ScalarType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}
function fits(value: unknown, schema: EnumSchema): boolean {
  const key = scalarKey(value);
  return matches(value, schema.type) && key !== null && schema.values.has(key);
}
function propertySchema(value: unknown): EnumSchema | null {
  if (
    !record(value) ||
    ['$ref', '$dynamicRef', 'oneOf', 'anyOf', 'allOf', 'not'].some((key) =>
      Object.hasOwn(value, key),
    )
  )
    return null;
  if (value.enum === undefined) return null;
  if (
    !only(value, ['type', 'enum']) ||
    !scalarType(value.type) ||
    !Array.isArray(value.enum) ||
    value.enum.length === 0
  )
    return null;
  const values = new Set<string>();
  for (const item of value.enum) {
    const key = scalarKey(item);
    if (key === null || !matches(item, value.type) || values.has(key)) return null;
    values.add(key);
  }
  return { type: value.type, values };
}
function objectProperties(value: unknown): Map<string, EnumSchema | null> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  if (
    value.required !== undefined &&
    (!Array.isArray(value.required) || value.required.some((n) => typeof n !== 'string'))
  )
    return null;
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
    return null;
  const result = new Map<string, EnumSchema | null>();
  for (const name of Object.keys(value.properties).sort(compareStrings))
    result.set(name, propertySchema(value.properties[name]));
  return result;
}
function examples(value: unknown): Map<string, Record<string, unknown> | null> | null {
  const result = new Map<string, Record<string, unknown> | null>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) {
      result.set(name, null);
      continue;
    }
    if (
      !only(entry, ['summary', 'description', 'value']) ||
      (entry.summary !== undefined && typeof entry.summary !== 'string') ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    if (!Object.hasOwn(entry, 'value')) {
      result.set(name, null);
      continue;
    }
    result.set(name, record(entry.value) ? entry.value : null);
  }
  return result;
}
function requestMedia(value: unknown): Map<string, MediaExamples> | null {
  const result = new Map<string, MediaExamples>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  const seen = new Set<string>();
  for (const rawType of Object.keys(value).sort(compareStrings)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(rawType)) return null;
    const mediaType = rawType.toLowerCase();
    if (seen.has(mediaType)) return null;
    seen.add(mediaType);
    const media = value[rawType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (!mediaType.endsWith('/json') && !mediaType.endsWith('+json')) continue;
    const properties = objectProperties(media.schema);
    const labelled = examples(media.examples);
    if (!properties || !labelled) return null;
    result.set(mediaType, { properties, examples: labelled });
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
        (op.operationId !== undefined && typeof op.operationId !== 'string')
      )
        return null;
      let media = new Map<string, MediaExamples>();
      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.required !== undefined && typeof body.required !== 'boolean') ||
          !record(body.content)
        )
          return null;
        const parsed = requestMedia(body.content);
        if (!parsed) return null;
        media = parsed;
      }
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}
function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}
/** Compares retained labelled inline JSON request examples at the caller's decoded-document boundary. */
export function compareOpenApiRequestExampleEnums(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Extract<Diagnostic, { code: 'invalid-request-example-enum' }>[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [mediaType, oldMedia] of oldOperation.media) {
      const currentMedia = currentOperation.media.get(mediaType);
      if (!currentMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleName);
        if (!oldExample || !currentExample) continue;
        for (const [property, currentSchema] of currentMedia.properties) {
          if (
            !currentSchema ||
            !Object.hasOwn(currentExample, property) ||
            fits(currentExample[property], currentSchema)
          )
            continue;
          const oldSchema = oldMedia.properties.get(property);
          if (
            !oldSchema ||
            !Object.hasOwn(oldExample, property) ||
            !fits(oldExample[property], oldSchema)
          )
            continue;
          diagnostics.push({
            code: 'invalid-request-example-enum',
            path: currentOperation.path,
            method: currentOperation.method,
            mediaType,
            exampleName,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.mediaType, b.mediaType) ||
      compareStrings(a.exampleName, b.exampleName) ||
      compareStrings(a.property, b.property),
  );
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
