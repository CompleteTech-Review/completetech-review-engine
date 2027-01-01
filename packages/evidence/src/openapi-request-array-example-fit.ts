/** Bounded offline check for retained inline JSON request arrays newly rejected by uniqueItems. */
export const OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ArraySchema = { uniqueItems: boolean };
type Example = { key: string; value: unknown };
type Media = { schema: ArraySchema; examples: Map<string, Example> };
type Operation = { path: string; method: Method; media: Map<string, Media> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'duplicate-request-array-example';
      path: string;
      method: Method;
      mediaType: 'application/json';
      exampleKey: string;
      duplicateIndices: readonly [number, number];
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

function hasComposition(value: Record<string, unknown>): boolean {
  return ['$ref', 'oneOf', 'anyOf', 'allOf', 'not'].some((key) => Object.hasOwn(value, key));
}

function parseSchema(value: unknown): ArraySchema | null | false {
  if (!record(value)) return false;
  if (hasComposition(value)) return false;
  if (value.type !== 'array') return null;
  if (!only(value, ['type', 'items', 'uniqueItems', 'minItems', 'maxItems'])) return false;
  if (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean') return false;
  for (const key of ['minItems', 'maxItems']) {
    const constraint = value[key];
    if (
      constraint !== undefined &&
      (!Number.isSafeInteger(constraint) || (constraint as number) < 0)
    )
      return false;
  }
  if (
    value.minItems !== undefined &&
    value.maxItems !== undefined &&
    (value.minItems as number) > (value.maxItems as number)
  )
    return false;
  if (value.items !== undefined) {
    if (!record(value.items) || hasComposition(value.items)) return false;
  }
  return { uniqueItems: value.uniqueItems === true };
}

function parseExamples(media: Record<string, unknown>): Map<string, Example> | null {
  const result = new Map<string, Example>();
  if (Object.hasOwn(media, 'example')) {
    if (Array.isArray(media.example) && jsonKey(media.example) === null) return null;
    result.set('@inline-example', { key: 'example', value: media.example });
  }
  if (media.examples === undefined) return result;
  if (!record(media.examples)) return null;
  for (const name of Object.keys(media.examples).sort(compareStrings)) {
    const entry = media.examples[name];
    if (!record(entry)) return null;
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (
      !only(entry, ['summary', 'description', 'value']) ||
      (entry.summary !== undefined && typeof entry.summary !== 'string') ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    if (Object.hasOwn(entry, 'value')) {
      if (Array.isArray(entry.value) && jsonKey(entry.value) === null) return null;
      result.set(`@named:${name}`, { key: name, value: entry.value });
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
      !only(pathItem, ['parameters', ...methods]) ||
      (pathItem.parameters !== undefined && !Array.isArray(pathItem.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      const operation = pathItem[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const mediaEntries = new Map<string, Media>();
      if (operation.requestBody !== undefined) {
        const body = operation.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          !record(body.content)
        )
          return null;
        const seen = new Set<string>();
        for (const mediaType of Object.keys(body.content).sort(compareStrings)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (seen.has(canonical)) return null;
          seen.add(canonical);
          const entry = body.content[mediaType];
          if (
            !record(entry) ||
            !only(entry, ['schema', 'example', 'examples', 'encoding']) ||
            (entry.encoding !== undefined && !record(entry.encoding))
          )
            return null;
          if (canonical !== 'application/json') continue;
          const schema = parseSchema(entry.schema);
          if (schema === false) return null;
          if (!schema) continue;
          const examples = parseExamples(entry);
          if (!examples) return null;
          mediaEntries.set(canonical, { schema, examples });
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, media: mediaEntries });
    }
  }
  return result;
}

function jsonKey(value: unknown): string | null {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isFinite(value))
    return `number:${Object.is(value, -0) ? '0' : String(value)}`;
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`;
  if (Array.isArray(value)) {
    if (value.length > 100) return null;
    const parts = value.map(jsonKey);
    return parts.some((part) => part === null) ? null : `array:[${parts.join(',')}]`;
  }
  if (record(value)) {
    const keys = Object.keys(value).sort(compareStrings);
    if (keys.length > 100) return null;
    const parts = keys.map((key) => {
      const item = jsonKey(value[key]);
      return item === null ? null : `${JSON.stringify(key)}:${item}`;
    });
    return parts.some((part) => part === null) ? null : `object:{${parts.join(',')}}`;
  }
  return null;
}

function firstDuplicate(value: unknown): readonly [number, number] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const seen = new Map<string, number>();
  for (let index = 0; index < value.length; index++) {
    const key = jsonKey(value[index]);
    if (key === null) return null;
    const previous = seen.get(key);
    if (previous !== undefined) return [previous, index];
    seen.set(key, index);
  }
  return null;
}

function sameJson(a: unknown, b: unknown): boolean {
  const first = jsonKey(a);
  return first !== null && first === jsonKey(b);
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports retained explicit request examples newly rejected by array uniqueItems. */
export function compareOpenApiRequestArrayExampleFit(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  let work = 0;
  for (const [operationKey, oldOperation] of oldOperations) {
    const current = newOperations.get(operationKey);
    if (!current) continue;
    for (const [mediaType, oldMedia] of oldOperation.media) {
      const nextMedia = current.media.get(mediaType);
      if (!nextMedia || !nextMedia.schema.uniqueItems) continue;
      for (const [exampleId, oldExample] of oldMedia.examples) {
        if (++work > 20000) return inconclusive();
        const nextExample = nextMedia.examples.get(exampleId);
        if (
          !nextExample ||
          oldMedia.schema.uniqueItems ||
          !sameJson(oldExample.value, nextExample.value)
        )
          continue;
        const duplicateIndices = firstDuplicate(nextExample.value);
        if (duplicateIndices)
          diagnostics.push({
            code: 'duplicate-request-array-example',
            path: current.path,
            method: current.method,
            mediaType: 'application/json',
            exampleKey: oldExample.key,
            duplicateIndices,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.exampleKey, b.exampleKey) ||
      a.duplicateIndices[0] - b.duplicateIndices[0] ||
      a.duplicateIndices[1] - b.duplicateIndices[1]
    );
  });
  return {
    validatorVersion: OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
