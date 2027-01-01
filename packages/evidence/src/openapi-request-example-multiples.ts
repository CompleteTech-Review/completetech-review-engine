/** A narrow offline check of retained inline JSON request examples against numeric multipleOf constraints; no parsing or provenance verification. */
export const OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const MAX_DECIMAL_TEXT_LENGTH = 64;
const MAX_DECIMAL_DIGITS = 32;
const MAX_DECIMAL_EXPONENT = 400;

type Method = (typeof methods)[number];
type CanonicalDecimal = { mantissa: bigint; exp: number };
type PropertySchema =
  { kind: 'multipleOf'; type: 'number' | 'integer'; divisor: CanonicalDecimal } | { kind: 'other' };
type MediaEntry = {
  properties: Map<string, PropertySchema>;
  examples: Map<string, Record<string, unknown>>;
};
type OperationRequests = {
  path: string;
  method: Method;
  content: Map<string, MediaEntry>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-request-example-multiple-of';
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
    Object.hasOwn(value, '$dynamicRef') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  );
}

function parseCanonicalDecimal(value: number): CanonicalDecimal | null {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return { mantissa: 0n, exp: 0 };
  const text = String(Math.abs(value));
  if (text.length > MAX_DECIMAL_TEXT_LENGTH) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return null;
  const intPart = match[1]!;
  const fracPart = match[2] ?? '';
  const rawExp = match[3] !== undefined ? Number(match[3]) : 0;
  if (!Number.isSafeInteger(rawExp) || Math.abs(rawExp) > MAX_DECIMAL_EXPONENT) return null;
  let digits = (intPart + fracPart).replace(/^0+/, '');
  if (digits.length === 0) return { mantissa: 0n, exp: 0 };
  let exp = rawExp - fracPart.length;
  const trimmed = digits.replace(/0+$/, '');
  exp += digits.length - trimmed.length;
  digits = trimmed;
  if (digits.length > MAX_DECIMAL_DIGITS || Math.abs(exp) > MAX_DECIMAL_EXPONENT) return null;
  return { mantissa: BigInt(digits), exp };
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n % mod;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function isMultipleOf(value: CanonicalDecimal, divisor: CanonicalDecimal): boolean {
  if (divisor.mantissa <= 0n) return false;
  if (value.mantissa === 0n) return true;
  const shift = value.exp - divisor.exp;
  if (shift >= 0) {
    return (
      ((value.mantissa % divisor.mantissa) * modPow(10n, BigInt(shift), divisor.mantissa)) %
        divisor.mantissa ===
      0n
    );
  }
  const scale = -shift;
  if (value.mantissa % divisor.mantissa !== 0n) return false;
  if (scale > MAX_DECIMAL_DIGITS) return false;
  return (value.mantissa / divisor.mantissa) % 10n ** BigInt(scale) === 0n;
}

function isJsonMediaType(canonical: string): boolean {
  return (
    canonical === 'application/json' || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(canonical)
  );
}

function sameNumericValue(a: number, b: number): boolean {
  const normalizedA = a === 0 ? 0 : a;
  const normalizedB = b === 0 ? 0 : b;
  return Object.is(normalizedA, normalizedB);
}

function extractPropertySchema(value: unknown): PropertySchema | null {
  if (!record(value) || hasCompositionOrRef(value)) return null;
  if (!Object.hasOwn(value, 'multipleOf')) {
    return { kind: 'other' };
  }
  if (!only(value, ['type', 'multipleOf'])) return null;
  if (value.type !== 'number' && value.type !== 'integer') return null;
  if (
    typeof value.multipleOf !== 'number' ||
    !Number.isFinite(value.multipleOf) ||
    value.multipleOf <= 0
  ) {
    return null;
  }
  const divisor = parseCanonicalDecimal(value.multipleOf);
  if (!divisor) return null;
  return { kind: 'multipleOf', type: value.type, divisor };
}

function extractJsonObjectProperties(value: unknown): Map<string, PropertySchema> | null {
  if (
    !record(value) ||
    hasCompositionOrRef(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties'])
  ) {
    return null;
  }
  if (value.type !== 'object' || !record(value.properties)) return null;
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
  const properties = new Map<string, PropertySchema>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const schema = extractPropertySchema(value.properties[name]);
    if (!schema) return null;
    properties.set(name, schema);
  }
  return properties;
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

function extractRequestContent(value: unknown): Map<string, MediaEntry> | null {
  const result = new Map<string, MediaEntry>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  if (!only(value, ['description', 'required', 'content'])) return null;
  if (value.description !== undefined && typeof value.description !== 'string') return null;
  if (value.required !== undefined && typeof value.required !== 'boolean') return null;
  if (!record(value.content)) return null;
  const seen = new Set<string>();
  const jsonEntries: Array<[string, Record<string, unknown>]> = [];
  for (const key of Object.keys(value.content)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value.content[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    if (isJsonMediaType(canonical)) jsonEntries.push([canonical, media]);
  }
  jsonEntries.sort(([a], [b]) => compareStrings(a, b));
  for (const [canonical, media] of jsonEntries) {
    if (media.schema === undefined) continue;
    const properties = extractJsonObjectProperties(media.schema);
    if (!properties) return null;
    const examples = extractInlineExamples(media.examples);
    if (!examples) return null;
    result.set(canonical, { properties, examples });
  }
  return result;
}

function extract(value: unknown): Map<string, OperationRequests> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, OperationRequests>();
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
      ) {
        return null;
      }
      const content = extractRequestContent(op.requestBody);
      if (!content) return null;
      result.set(JSON.stringify([path, method]), { path, method, content });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained inline JSON request examples cease to satisfy declared numeric
 * `multipleOf` constraints on retained path, method and media-type combinations.
 * Caller-decoded inputs must already carry verified provenance before assigning `static_tool`
 * downstream; this helper performs no I/O or parsing.
 */
export function compareOpenApiRequestExampleMultiples(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION;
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
    if (!currentOperation) continue;
    for (const [mediaType, oldMedia] of oldOperation.content) {
      const currentMedia = currentOperation.content.get(mediaType);
      if (!currentMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleName);
        if (!currentExample) continue;
        for (const [property, currentProperty] of currentMedia.properties) {
          if (currentProperty.kind !== 'multipleOf') continue;
          if (!Object.hasOwn(oldExample, property) || !Object.hasOwn(currentExample, property)) {
            continue;
          }
          const oldValue = oldExample[property];
          const currentValue = currentExample[property];
          if (typeof oldValue !== 'number' || typeof currentValue !== 'number') continue;
          if (!sameNumericValue(oldValue, currentValue)) continue;
          const decimalValue = parseCanonicalDecimal(currentValue);
          if (!decimalValue) return inconclusive();
          if (isMultipleOf(decimalValue, currentProperty.divisor)) continue;
          const oldProperty = oldMedia.properties.get(property);
          if (
            oldProperty?.kind === 'multipleOf' &&
            !isMultipleOf(decimalValue, oldProperty.divisor)
          ) {
            continue;
          }
          diagnostics.push({
            code: 'invalid-request-example-multiple-of',
            path: oldOperation.path,
            method: oldOperation.method,
            mediaType,
            exampleName,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
