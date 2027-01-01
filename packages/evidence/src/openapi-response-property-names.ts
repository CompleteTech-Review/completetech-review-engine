/** A narrow comparison of key-set widening on retained OpenAPI 3.1 JSON response maps. */
export const OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type MapSchema = { names: readonly string[] | null };
type ResponseMedia = Map<string, MapSchema>;
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'widened-response-property-names' | 'unrestricted-response-property-names';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      propertyNames: readonly string[];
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

// Bound ignored payloads too, and reject cycles, sparse arrays and non-JSON values.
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
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length))) {
      throw new Error('invalid or oversized input');
    }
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

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function extractMap(value: unknown): MapSchema | null {
  if (!record(value) || !only(value, ['type', 'propertyNames', 'additionalProperties']))
    return null;
  if (value.type !== 'object' || value.additionalProperties === false) return null;
  if (
    value.additionalProperties !== undefined &&
    value.additionalProperties !== true &&
    (!record(value.additionalProperties) ||
      Object.keys(value.additionalProperties).some((key) =>
        ['$ref', '$dynamicRef', 'allOf', 'anyOf', 'oneOf', 'not'].includes(key),
      ))
  )
    return null;
  // A direct object map has no declared properties; closed objects and other constraints
  // need full JSON Schema evaluation and are intentionally outside this comparator.
  if (value.propertyNames === undefined) return { names: null };
  if (!record(value.propertyNames) || !only(value.propertyNames, ['enum'])) return null;
  if (!Array.isArray(value.propertyNames.enum) || value.propertyNames.enum.length === 0)
    return null;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const name of value.propertyNames.enum) {
    if (typeof name !== 'string' || seen.has(name)) return null;
    seen.add(name);
    names.push(name);
  }
  return { names: names.sort(compareStrings) };
}

function extractContent(value: unknown, inspect: boolean): ResponseMedia | null {
  const result: ResponseMedia = new Map();
  if (value === undefined) return result;
  if (!record(value)) return null;
  const seen = new Set<string>();
  const keys: Array<{ raw: string; canonical: string }> = [];
  for (const raw of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(raw)) return null;
    const canonical = raw.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    keys.push({ raw, canonical });
  }
  keys.sort((a, b) => compareStrings(a.canonical, b.canonical));
  for (const { raw, canonical } of keys) {
    const media = value[raw];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    if (inspect && isJsonMediaType(canonical)) {
      const map = extractMap(media.schema);
      if (!map) return null;
      result.set(canonical, map);
    }
  }
  return result;
}

function extractResponses(value: unknown): Map<string, ResponseMedia> | null {
  if (!record(value)) return null;
  const result = new Map<string, ResponseMedia>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    const content = extractContent(response.content, status.startsWith('2'));
    if (!content) return null;
    if (status.startsWith('2')) result.set(status, content);
  }
  return result;
}

function extract(
  value: unknown,
): Map<string, { path: string; method: Method; responses: Map<string, ResponseMedia> }> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<
    string,
    { path: string; method: Method; responses: Map<string, ResponseMedia> }
  >();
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion: OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compare widened key sets on retained inline OpenAPI 3.1 JSON response maps. */
export function compareOpenApiResponsePropertyNames(before: unknown, after: unknown) {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia) continue;
      for (const [mediaType, oldMap] of oldMedia) {
        const currentMap = currentMedia.get(mediaType);
        if (!currentMap || oldMap.names === null) continue;
        if (currentMap.names === null) {
          diagnostics.push({
            code: 'unrestricted-response-property-names',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            propertyNames: oldMap.names,
            evidenceLevel: 'static_tool',
          });
          continue;
        }
        const oldNames = new Set(oldMap.names);
        const added = currentMap.names.filter((name) => !oldNames.has(name));
        if (added.length > 0) {
          diagnostics.push({
            code: 'widened-response-property-names',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            propertyNames: added,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
