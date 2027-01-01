/** Offline exact comparison of producer integer domains against binary64 integer consumers. */
export const LOG_CONSUMER_NUMERIC_PRECISION_VERSION = '1.0.0';

export type LogNumericRepresentation =
  'binary64_integer' | 'exact_integer' | 'string_decimal' | 'unspecified';

export interface LogNumericSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface LogProducerIntegerBounds {
  readonly min: string;
  readonly max: string;
}

export interface LogProducerIntegerField {
  readonly path: readonly string[];
  /** null means no bounds declaration was supplied; it does not imply safe or unsafe. */
  readonly bounds: LogProducerIntegerBounds | null;
  readonly location: LogNumericSourceLocation;
}

export interface LogProducerIntegerStream {
  readonly name: string;
  readonly complete: boolean;
  readonly fields: readonly LogProducerIntegerField[];
}

export interface LogConsumerNumericInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly streams: readonly LogProducerIntegerStream[];
  };
}

export interface LogConsumerNumericRequirement {
  readonly stream: string;
  readonly path: readonly string[];
  readonly representation: LogNumericRepresentation;
  readonly location: LogNumericSourceLocation;
}

export interface LogConsumerNumericPrecisionConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerNumericRequirement[];
}

export interface LogConsumerNumericPrecisionInput {
  readonly before: LogConsumerNumericInventory;
  readonly after: LogConsumerNumericInventory;
  readonly consumers: readonly LogConsumerNumericPrecisionConsumer[];
}

export type LogConsumerNumericPrecisionDiagnostic =
  | {
      readonly code: 'incomplete-stream' | 'missing-bounds' | 'unspecified-representation';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly stream: string;
      readonly path: readonly string[];
      readonly consumerLocation: LogNumericSourceLocation;
    }
  | {
      readonly code: 'binary64-precision-loss';
      readonly state: 'newly-incompatible' | 'existing-mismatch';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly stream: string;
      readonly path: readonly string[];
      readonly witness: string;
      readonly beforeBounds: LogProducerIntegerBounds;
      readonly afterBounds: LogProducerIntegerBounds;
      readonly sourceLocations: {
        readonly producerBefore: LogNumericSourceLocation;
        readonly producerAfter: LogNumericSourceLocation;
        readonly consumer: LogNumericSourceLocation;
      };
    };

export interface LogConsumerNumericPrecisionResult {
  readonly validatorVersion: typeof LOG_CONSUMER_NUMERIC_PRECISION_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerNumericPrecisionDiagnostic[];
}

const MAX_STREAMS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_CONSUMERS = 1_000;
const MAX_REQUIREMENTS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
const MAX_PATH_SEGMENTS = 8;
const MAX_ENDPOINT_DIGITS = 4_096;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const SOURCE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const SIGNED_DECIMAL_INT = /^(?:0|[+-]?[1-9][0-9]*)$/;
const REPRESENTATIONS = new Set<string>([
  'binary64_integer',
  'exact_integer',
  'string_decimal',
  'unspecified',
]);

/** 2^53 is exactly representable in IEEE 754 binary64; 2^53 + 1 is the first unrepresentable integer. */
const MAX_SAFE_MAGNITUDE = 2n ** 53n;
/** Largest finite integer representable in IEEE 754 binary64: (2^53 - 1) * 2^971. */
const MAX_BINARY64_INTEGER = (2n ** 53n - 1n) * 2n ** 971n;

function invalid(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}

function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

function copyLocation(location: LogNumericSourceLocation): LogNumericSourceLocation {
  return location.column === undefined
    ? { path: location.path, line: location.line }
    : { path: location.path, line: location.line, column: location.column };
}

function parseLocation(value: unknown): LogNumericSourceLocation {
  if (
    !plain(value) ||
    typeof value.path !== 'string' ||
    value.path.length === 0 ||
    value.path.length > 512 ||
    !SOURCE_PATH.test(value.path) ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) <= 0
  ) {
    invalid();
  }
  if (value.column !== undefined) {
    if (!Number.isSafeInteger(value.column) || (value.column as number) <= 0) {
      invalid();
    }
    return { path: value.path, line: value.line as number, column: value.column as number };
  }
  return { path: value.path, line: value.line as number };
}

function parseDecimalInteger(value: unknown): { readonly raw: string; readonly value: bigint } {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_ENDPOINT_DIGITS + 1 ||
    !SIGNED_DECIMAL_INT.test(value)
  ) {
    invalid();
  }
  const digitCount =
    value.startsWith('+') || value.startsWith('-') ? value.length - 1 : value.length;
  if (digitCount > MAX_ENDPOINT_DIGITS) invalid();
  const parsed = BigInt(value);
  return { raw: parsed.toString(), value: parsed };
}

function bitLength(value: bigint): number {
  return value === 0n ? 0 : value.toString(2).length;
}

function isExactBinary64Integer(value: bigint): boolean {
  const abs = value < 0n ? -value : value;
  if (abs <= MAX_SAFE_MAGNITUDE) return true;
  if (abs > MAX_BINARY64_INTEGER) return false;
  const exp = bitLength(abs) - 1;
  const shift = BigInt(exp - 52);
  const mask = (1n << shift) - 1n;
  return (abs & mask) === 0n;
}

function findUnrepresentableBinary64Integer(min: bigint, max: bigint): bigint | null {
  if (!isExactBinary64Integer(min)) return min;
  if (!isExactBinary64Integer(max)) return max;
  if (min === max) return null;
  if (min < -MAX_SAFE_MAGNITUDE || min >= MAX_SAFE_MAGNITUDE) return min + 1n;
  const firstPositiveGap = MAX_SAFE_MAGNITUDE + 1n;
  return firstPositiveGap <= max ? firstPositiveGap : null;
}

interface ValidBounds {
  readonly minRaw: string;
  readonly maxRaw: string;
  readonly min: bigint;
  readonly max: bigint;
}

interface ValidField {
  readonly bounds: ValidBounds | null;
  readonly location: LogNumericSourceLocation;
}

interface ValidStream {
  readonly complete: boolean;
  readonly fields: Map<string, ValidField>;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly streams: Map<string, ValidStream>;
}

function validatePath(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > MAX_PATH_SEGMENTS ||
    value.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part))
  ) {
    invalid();
  }
  return [...(value as string[])];
}

function validateInventory(value: unknown): ValidInventory {
  if (!plain(value) || typeof value.complete !== 'boolean' || !plain(value.contract)) invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.streams) ||
    contract.streams.length > MAX_STREAMS
  ) {
    invalid();
  }
  const streams = new Map<string, ValidStream>();
  let fieldCount = 0;
  for (const rawStream of contract.streams) {
    if (
      !plain(rawStream) ||
      typeof rawStream.name !== 'string' ||
      !IDENTIFIER.test(rawStream.name) ||
      streams.has(rawStream.name) ||
      typeof rawStream.complete !== 'boolean' ||
      !Array.isArray(rawStream.fields)
    ) {
      invalid();
    }
    const fields = new Map<string, ValidField>();
    for (const rawField of rawStream.fields) {
      if (++fieldCount > MAX_FIELDS || !plain(rawField)) invalid();
      const path = validatePath(rawField.path);
      const key = pathKey(path);
      if (fields.has(key)) invalid();
      const location = parseLocation(rawField.location);
      let bounds: ValidBounds | null;
      if (rawField.bounds === null) {
        bounds = null;
      } else {
        if (!plain(rawField.bounds)) invalid();
        const min = parseDecimalInteger(rawField.bounds.min);
        const max = parseDecimalInteger(rawField.bounds.max);
        if (min.value > max.value) invalid();
        bounds = { minRaw: min.raw, maxRaw: max.raw, min: min.value, max: max.value };
      }
      fields.set(key, { bounds, location });
    }
    streams.set(rawStream.name, { complete: rawStream.complete, fields });
  }
  return { complete: value.complete, version: contract.version, streams };
}

interface ValidRequirement {
  readonly stream: string;
  readonly path: readonly string[];
  readonly representation: LogNumericRepresentation;
  readonly location: LogNumericSourceLocation;
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly ValidRequirement[];
}

function validateConsumers(value: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  const consumers: ValidConsumer[] = [];
  let requirementCount = 0;
  for (const rawConsumer of value) {
    if (
      !plain(rawConsumer) ||
      typeof rawConsumer.id !== 'string' ||
      !IDENTIFIER.test(rawConsumer.id) ||
      ids.has(rawConsumer.id) ||
      typeof rawConsumer.schemaVersion !== 'string' ||
      !VERSION.test(rawConsumer.schemaVersion) ||
      !Array.isArray(rawConsumer.requirements)
    ) {
      invalid();
    }
    ids.add(rawConsumer.id);
    const seen = new Set<string>();
    const requirements: ValidRequirement[] = [];
    for (const rawReq of rawConsumer.requirements) {
      if (
        ++requirementCount > MAX_REQUIREMENTS ||
        !plain(rawReq) ||
        typeof rawReq.stream !== 'string' ||
        !IDENTIFIER.test(rawReq.stream) ||
        typeof rawReq.representation !== 'string' ||
        !REPRESENTATIONS.has(rawReq.representation)
      ) {
        invalid();
      }
      const path = validatePath(rawReq.path);
      const key = `${rawReq.stream}\0${pathKey(path)}`;
      if (seen.has(key)) invalid();
      seen.add(key);
      requirements.push({
        stream: rawReq.stream,
        path,
        representation: rawReq.representation as LogNumericRepresentation,
        location: parseLocation(rawReq.location),
      });
    }
    consumers.push({
      id: rawConsumer.id,
      schemaVersion: rawConsumer.schemaVersion,
      requirements,
    });
  }
  return consumers;
}

/** Compares declared producer integer domains against explicitly typed binary64 integer consumers. */
export function compareLogConsumerNumericPrecision(
  input: LogConsumerNumericPrecisionInput,
): LogConsumerNumericPrecisionResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  const diagnostics: LogConsumerNumericPrecisionDiagnostic[] = [];
  const push = (diagnostic: LogConsumerNumericPrecisionDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };

  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      if (
        requirement.representation === 'exact_integer' ||
        requirement.representation === 'string_decimal'
      ) {
        continue;
      }

      const identity = {
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        stream: requirement.stream,
        path: [...requirement.path],
      };

      if (requirement.representation === 'unspecified') {
        push({
          code: 'unspecified-representation',
          ...identity,
          consumerLocation: copyLocation(requirement.location),
        });
        continue;
      }

      const oldStream = before.streams.get(requirement.stream);
      const newStream = after.streams.get(requirement.stream);
      if (
        (oldStream && !oldStream.complete) ||
        (newStream && !newStream.complete) ||
        ((!oldStream || !newStream) && (!before.complete || !after.complete))
      ) {
        push({
          code: 'incomplete-stream',
          ...identity,
          consumerLocation: copyLocation(requirement.location),
        });
        continue;
      }

      const oldField = oldStream?.fields.get(pathKey(requirement.path));
      const newField = newStream?.fields.get(pathKey(requirement.path));
      if (!oldField || !newField || oldField.bounds === null || newField.bounds === null) {
        push({
          code: 'missing-bounds',
          ...identity,
          consumerLocation: copyLocation(requirement.location),
        });
        continue;
      }

      const afterWitness = findUnrepresentableBinary64Integer(
        newField.bounds.min,
        newField.bounds.max,
      );
      if (afterWitness === null) continue;

      const beforeWitness = findUnrepresentableBinary64Integer(
        oldField.bounds.min,
        oldField.bounds.max,
      );
      push({
        code: 'binary64-precision-loss',
        state: beforeWitness === null ? 'newly-incompatible' : 'existing-mismatch',
        ...identity,
        witness: afterWitness.toString(),
        beforeBounds: { min: oldField.bounds.minRaw, max: oldField.bounds.maxRaw },
        afterBounds: { min: newField.bounds.minRaw, max: newField.bounds.maxRaw },
        sourceLocations: {
          producerBefore: copyLocation(oldField.location),
          producerAfter: copyLocation(newField.location),
          consumer: copyLocation(requirement.location),
        },
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.stream, b.stream) ||
      comparePath(a.path, b.path) ||
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.code, b.code),
  );

  const status = diagnostics.some(
    (item) =>
      item.code === 'incomplete-stream' ||
      item.code === 'missing-bounds' ||
      item.code === 'unspecified-representation',
  )
    ? 'inconclusive'
    : 'complete';

  return {
    validatorVersion: LOG_CONSUMER_NUMERIC_PRECISION_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
