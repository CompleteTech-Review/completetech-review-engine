/** A narrow offline check of retained inline JSON request examples against OpenAPI 3.1 dependentRequired; no parsing, I/O or provenance verification. */
export const OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const sortedMethods = [...methods].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
type Method = (typeof methods)[number];
type MediaEntry = {
  dependentRequired: Map<string, readonly string[]>;
  examples: Map<string, Record<string, unknown>>;
};
type OperationRequest = {
  path: string;
  method: Method;
  media: MediaEntry | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'missing-dependent-required-property';
      path: string;
      method: Method;
      mediaType: 'application/json';
      exampleName: string;
      missingProperty: string;
      triggeredBy: readonly string[];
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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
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

function hasCompositionOrRef(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not') ||
    Object.hasOwn(value, 'if') ||
    Object.hasOwn(value, 'then') ||
    Object.hasOwn(value, 'else') ||
    Object.hasOwn(value, 'dependentSchemas') ||
    Object.hasOwn(value, 'dependencies')
  );
}

function extractDependentRequired(value: unknown): Map<string, readonly string[]> | null {
  if (
    !record(value) ||
    hasCompositionOrRef(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties', 'dependentRequired'])
  ) {
    return null;
  }
  if (value.type !== 'object') return null;
  if (value.properties !== undefined && !record(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) return null;
      seen.add(item);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return null;
  }
  const rules = new Map<string, readonly string[]>();
  if (value.dependentRequired === undefined) return rules;
  if (!record(value.dependentRequired)) return null;
  for (const trigger of Object.keys(value.dependentRequired).sort(compareStrings)) {
    const siblings = value.dependentRequired[trigger];
    if (!Array.isArray(siblings)) return null;
    const seen = new Set<string>();
    for (const sibling of siblings) {
      if (typeof sibling !== 'string' || seen.has(sibling)) return null;
      seen.add(sibling);
    }
    rules.set(trigger, [...seen].sort(compareStrings));
  }
  return rules;
}

function extractInlineExamples(value: unknown): Map<string, Record<string, unknown>> | null {
  const examples = new Map<string, Record<string, unknown>>();
  if (value === undefined) return examples;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    // External examples and references are treated as unavailable; never resolve them.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (!Object.hasOwn(entry, 'value')) continue;
    if (!record(entry.value)) return null;
    examples.set(name, entry.value);
  }
  return examples;
}

function extractRequestBody(
  value: unknown,
): { ok: true; media: MediaEntry | null } | { ok: false } {
  if (value === undefined) return { ok: true, media: null };
  if (!record(value) || !only(value, ['description', 'required', 'content'])) {
    return { ok: false };
  }
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  ) {
    return { ok: false };
  }
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value.content)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return { ok: false };
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    const media = value.content[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (canonical === 'application/json') jsonMedia = media;
  }
  if (!jsonMedia) return { ok: true, media: null };
  const dependentRequired = extractDependentRequired(jsonMedia.schema);
  if (!dependentRequired) return { ok: false };
  const examples = extractInlineExamples(jsonMedia.examples);
  if (!examples) return { ok: false };
  return { ok: true, media: { dependentRequired, examples } };
}

function extract(value: unknown): Map<string, OperationRequest> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, OperationRequest>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return null;
    }
    for (const method of sortedMethods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const requestBody = extractRequestBody(op.requestBody);
      if (!requestBody.ok) return null;
      result.set(JSON.stringify([path, method]), { path, method, media: requestBody.media });
    }
  }
  return result;
}

function findMissingDependencies(
  example: Record<string, unknown>,
  dependentRequired: Map<string, readonly string[]>,
): Map<string, string[]> {
  const missing = new Map<string, string[]>();
  for (const [trigger, siblings] of dependentRequired) {
    if (!Object.hasOwn(example, trigger)) continue;
    for (const sibling of siblings) {
      if (Object.hasOwn(example, sibling)) continue;
      const existing = missing.get(sibling);
      if (existing) {
        existing.push(trigger);
      } else {
        missing.set(sibling, [trigger]);
      }
    }
  }
  return missing;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained inline JSON request examples satisfy `dependentRequired`
 * on retained OpenAPI 3.1 object request schemas. Caller-decoded inputs must already
 * carry verified provenance before assigning `static_tool` downstream; this helper
 * performs no I/O, network retrieval or parsing.
 */
export function compareOpenApiRequestExampleDependencies(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation || !oldOperation.media || !currentOperation.media) continue;
    for (const [exampleName, oldExample] of oldOperation.media.examples) {
      const currentExample = currentOperation.media.examples.get(exampleName);
      if (!currentExample) continue;
      const oldMissing = findMissingDependencies(oldExample, oldOperation.media.dependentRequired);
      const newMissing = findMissingDependencies(
        currentExample,
        currentOperation.media.dependentRequired,
      );
      for (const missingProperty of [...newMissing.keys()].sort(compareStrings)) {
        if (oldMissing.has(missingProperty)) continue;
        const triggeredBy = newMissing.get(missingProperty) ?? [];
        diagnostics.push({
          code: 'missing-dependent-required-property',
          path: oldOperation.path,
          method: oldOperation.method,
          mediaType: 'application/json',
          exampleName,
          missingProperty,
          triggeredBy,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
