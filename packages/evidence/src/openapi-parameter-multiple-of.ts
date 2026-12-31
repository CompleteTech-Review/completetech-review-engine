/** A narrow offline comparison of multipleOf constraints on retained numeric OpenAPI parameters. */
export const OPENAPI_PARAMETER_MULTIPLE_OF_VERSION = '1.0.0';
const MAX_DIAGNOSTICS = 256;
const MAX_EXPONENT = 1000;
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type UncertaintyReason = 'integer-domain' | 'bounded-domain' | 'enum-domain';

/** Exact decimal value representing `digits * 10^(-scale)` with `digits > 0n` and `scale >= 0`. */
type Decimal = { digits: bigint; scale: number };

type SchemaState =
  | { kind: 'number'; multipleOf: Decimal | null }
  | { kind: 'non-numeric' }
  | { kind: 'uncertain'; reason: UncertaintyReason }
  | { kind: 'unknown' };

type Parameter = { name: string; in: Location; schema: SchemaState };
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };

export type OpenApiParameterMultipleOfDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'inconclusive-parameter-multiple-of';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      reason: UncertaintyReason;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'added-parameter-multiple-of' | 'tightened-parameter-multiple-of';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      before: string | null;
      after: string;
      counterexample: string;
      evidenceLevel: 'static_tool';
    };

export type OpenApiParameterMultipleOfResult = {
  validatorVersion: typeof OPENAPI_PARAMETER_MULTIPLE_OF_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiParameterMultipleOfDiagnostic[];
  truncated?: true;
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

function parsePositiveDecimal(value: unknown): Decimal | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;
  const intPart = match[1] ?? '';
  const fracPart = match[2] ?? '';
  const exponent = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) return null;
  const rawDigits = `${intPart}${fracPart}`.replace(/^0+/, '');
  if (rawDigits.length === 0) return null;
  let scale = fracPart.length - exponent;
  if (Math.abs(scale) > MAX_EXPONENT) return null;
  let digits = BigInt(rawDigits);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }
  return { digits, scale };
}

function formatDecimal(decimal: Decimal): string {
  const raw = decimal.digits.toString();
  if (decimal.scale === 0) return raw;
  if (raw.length <= decimal.scale) {
    return `0.${'0'.repeat(decimal.scale - raw.length)}${raw}`;
  }
  const split = raw.length - decimal.scale;
  return `${raw.slice(0, split)}.${raw.slice(split)}`;
}

function halfDecimal(decimal: Decimal): Decimal {
  let digits = decimal.digits * 5n;
  let scale = decimal.scale + 1;
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }
  return { digits, scale };
}

/** Returns true iff every integer multiple of `previous` is also an integer multiple of `next`. */
function dividesExactly(previous: Decimal, next: Decimal): boolean {
  if (next.scale >= previous.scale) {
    const numerator = previous.digits * 10n ** BigInt(next.scale - previous.scale);
    return numerator % next.digits === 0n;
  }
  const denominator = next.digits * 10n ** BigInt(previous.scale - next.scale);
  return previous.digits % denominator === 0n;
}

const boundKeywords = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const;
const enumKeywords = ['enum', 'const'] as const;
const supportedNumericKeywords = ['type', 'multipleOf', ...boundKeywords, ...enumKeywords] as const;

function extractSchema(value: unknown): SchemaState {
  if (!record(value)) return { kind: 'unknown' };
  if (value.type === 'string' || value.type === 'boolean') {
    return only(value, ['type']) ? { kind: 'non-numeric' } : { kind: 'unknown' };
  }
  if (value.type !== 'number' && value.type !== 'integer') return { kind: 'unknown' };
  if (!only(value, supportedNumericKeywords)) return { kind: 'unknown' };
  let multipleOf: Decimal | null = null;
  if (Object.hasOwn(value, 'multipleOf')) {
    const parsed = parsePositiveDecimal(value.multipleOf);
    if (!parsed) return { kind: 'unknown' };
    multipleOf = parsed;
  }
  if (value.type === 'integer') return { kind: 'uncertain', reason: 'integer-domain' };
  if (boundKeywords.some((key) => Object.hasOwn(value, key))) {
    return { kind: 'uncertain', reason: 'bounded-domain' };
  }
  if (enumKeywords.some((key) => Object.hasOwn(value, key))) {
    return { kind: 'uncertain', reason: 'enum-domain' };
  }
  return { kind: 'number', multipleOf };
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    )
      return null;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const item: Parameter = {
      name: p.name,
      in: p.in as Location,
      schema: extractSchema(p.schema),
    };
    const key = JSON.stringify([item.in, nameKey]);
    if (result.has(key)) return null;
    result.set(key, item);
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
      !only(item, ['parameters', ...methods])
    )
      return null;
    const inherited = parameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function inconclusive(
  diagnostics: readonly OpenApiParameterMultipleOfDiagnostic[] = [{ code: 'inconclusive' }],
  truncated?: true,
): OpenApiParameterMultipleOfResult {
  return {
    validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
    status: 'inconclusive',
    diagnostics,
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Compares inline `multipleOf` constraints on retained unconstrained numeric parameters
 * across two caller-decoded OpenAPI 3.0/3.1 documents.
 */
export function compareOpenApiParameterMultipleOf(
  before: unknown,
  after: unknown,
): OpenApiParameterMultipleOfResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: OpenApiParameterMultipleOfDiagnostic[] = [];
  const uncertainty: OpenApiParameterMultipleOfDiagnostic[] = [];

  for (const [opKey, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    const sortedParameters = [...oldOperation.parameters].sort(([a], [b]) => compareStrings(a, b));
    for (const [paramKey, oldParameter] of sortedParameters) {
      const currentParameter = currentOperation.parameters.get(paramKey);
      if (!currentParameter) continue;
      const oldSchema = oldParameter.schema;
      const newSchema = currentParameter.schema;

      if (oldSchema.kind === 'non-numeric' && newSchema.kind === 'non-numeric') continue;
      if (oldSchema.kind === 'unknown' || newSchema.kind === 'unknown') return inconclusive();
      const uncertainSchema =
        oldSchema.kind === 'uncertain'
          ? oldSchema
          : newSchema.kind === 'uncertain'
            ? newSchema
            : null;
      if (uncertainSchema) {
        uncertainty.push({
          code: 'inconclusive-parameter-multiple-of',
          path: currentOperation.path,
          method: currentOperation.method,
          parameter: { name: currentParameter.name, in: currentParameter.in },
          reason: uncertainSchema.reason,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (oldSchema.kind !== 'number' || newSchema.kind !== 'number') return inconclusive();

      if (!oldSchema.multipleOf && newSchema.multipleOf) {
        diagnostics.push({
          code: 'added-parameter-multiple-of',
          path: currentOperation.path,
          method: currentOperation.method,
          parameter: { name: currentParameter.name, in: currentParameter.in },
          before: null,
          after: formatDecimal(newSchema.multipleOf),
          counterexample: formatDecimal(halfDecimal(newSchema.multipleOf)),
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (
        oldSchema.multipleOf &&
        newSchema.multipleOf &&
        !dividesExactly(oldSchema.multipleOf, newSchema.multipleOf)
      ) {
        const previousText = formatDecimal(oldSchema.multipleOf);
        diagnostics.push({
          code: 'tightened-parameter-multiple-of',
          path: currentOperation.path,
          method: currentOperation.method,
          parameter: { name: currentParameter.name, in: currentParameter.in },
          before: previousText,
          after: formatDecimal(newSchema.multipleOf),
          counterexample: previousText,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  if (uncertainty.length > 0) {
    const truncated = uncertainty.length > MAX_DIAGNOSTICS;
    return inconclusive(uncertainty.slice(0, MAX_DIAGNOSTICS), truncated ? true : undefined);
  }

  const truncated = diagnostics.length > MAX_DIAGNOSTICS;
  return {
    validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
    status: 'complete',
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    ...(truncated ? { truncated: true } : {}),
  };
}
