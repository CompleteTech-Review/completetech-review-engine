/** Compares explicit multipleOf guarantees on bounded inline OpenAPI JSON response properties. */
export const OPENAPI_RESPONSE_DIVISIBILITY_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Decimal = { coefficient: bigint; scale: number };
type Property = { multipleOf?: Decimal } | 'other' | null;
type Properties = Map<string, Property>;
type Operation = {
  path: string;
  method: Method;
  responses: Map<string, Properties | null | undefined>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'relaxed-response-multiple-of';
      path: string;
      method: Method;
      status: string;
      property: string;
      before: number;
      after: number;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-response-multiple-of';
      path: string;
      method: Method;
      status: string;
      property: string;
      before: number;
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

function decimal(value: unknown): Decimal | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const match = /^([0-9]+)(?:\.([0-9]+))?(?:e([+-]?[0-9]+))?$/i.exec(value.toString());
  if (!match) return null;
  const fraction = match[2] ?? '';
  const exponent = Number(match[3] ?? 0);
  let digits = `${match[1]}${fraction}`.replace(/^0+/, '');
  let scale = fraction.length - exponent;
  if (!digits || Math.abs(scale) > 400) return null;
  if (scale < 0) {
    digits += '0'.repeat(-scale);
    scale = 0;
  }
  while (scale > 0 && digits.endsWith('0')) {
    digits = digits.slice(0, -1);
    scale--;
  }
  return { coefficient: BigInt(digits), scale };
}

function supportedProperty(value: unknown): Property {
  if (!record(value)) return null;
  if (value.type !== 'number') return Object.hasOwn(value, 'multipleOf') ? null : 'other';
  if (!only(value, ['type', 'multipleOf'])) return null;
  if (!Object.hasOwn(value, 'multipleOf')) return {};
  const multipleOf = decimal(value.multipleOf);
  return multipleOf ? { multipleOf } : null;
}

function properties(schema: unknown): Properties | null {
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties']) ||
    schema.type !== 'object' ||
    !record(schema.properties)
  )
    return null;
  const result: Properties = new Map();
  for (const name of Object.keys(schema.properties).sort(compareStrings))
    result.set(name, supportedProperty(schema.properties[name]));
  return result;
}

function responseContent(content: unknown): Properties | null | undefined {
  if (content === undefined) return undefined;
  if (!record(content)) return null;
  let foundJson = false;
  let schema: unknown;
  const seen = new Set<string>();
  for (const mediaType of Object.keys(content)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
    const canonical = mediaType.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = content[mediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (canonical === 'application/json') {
      foundJson = true;
      schema = media.schema;
    }
  }
  return foundJson ? properties(schema) : undefined;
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
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        !record(operation.responses)
      )
        return null;
      const responses = new Map<string, Properties | null | undefined>();
      for (const status of Object.keys(operation.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = operation.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        const found = responseContent(response.content);
        responses.set(status, status.startsWith('2') ? found : undefined);
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function isWholeMultiple(next: Decimal, previous: Decimal): boolean {
  const scale = Math.max(next.scale, previous.scale);
  const nextInteger = next.coefficient * 10n ** BigInt(scale - next.scale);
  const previousInteger = previous.coefficient * 10n ** BigInt(scale - previous.scale);
  return nextInteger % previousInteger === 0n;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_DIVISIBILITY_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_DIVISIBILITY_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares explicit positive decimal steps on retained properties in retained inline JSON 2xx responses. */
export function compareOpenApiResponseDivisibility(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_DIVISIBILITY_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const [status, oldProperties] of oldOperation.responses) {
      const currentProperties = currentOperation.responses.get(status);
      if (oldProperties === undefined || currentProperties === undefined) continue;
      if (oldProperties === null || currentProperties === null) return inconclusive();
      for (const [property, oldProperty] of oldProperties) {
        if (!currentProperties.has(property)) continue;
        const currentProperty = currentProperties.get(property);
        if (oldProperty === null || currentProperty === null || currentProperty === undefined)
          return inconclusive();
        if (oldProperty === 'other' && currentProperty === 'other') continue;
        if (oldProperty === 'other' || currentProperty === 'other') return inconclusive();
        const oldStep = oldProperty.multipleOf;
        const currentStep = currentProperty.multipleOf;
        if (!oldStep) continue;
        if (!currentStep) {
          diagnostics.push({
            code: 'removed-response-multiple-of',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            property,
            before: Number(`${oldStep.coefficient}e-${oldStep.scale}`),
            evidenceLevel: 'static_tool',
          });
        } else if (!isWholeMultiple(currentStep, oldStep)) {
          diagnostics.push({
            code: 'relaxed-response-multiple-of',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            property,
            before: Number(`${oldStep.coefficient}e-${oldStep.scale}`),
            after: Number(`${currentStep.coefficient}e-${currentStep.scale}`),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_DIVISIBILITY_VERSION,
    status: 'complete',
    diagnostics,
  };
}
