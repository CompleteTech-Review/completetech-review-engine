/** Pure comparison of caller-normalized log declarations; no execution is attested. */
export const STRUCTURED_LOG_VALIDATOR_VERSION = '1.0.0';
type Primitive = 'string' | 'number' | 'boolean';
export interface LogFieldContract {
  readonly name: string;
  readonly type: Primitive;
  readonly required: boolean;
  readonly nullable: boolean;
}
export interface StructuredLogContract {
  readonly version: string;
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly LogFieldContract[];
  }[];
}
export interface LogLocation {
  readonly path: string;
  readonly line: number;
}
export interface NormalizedLogEvent {
  readonly type: string;
  readonly location: LogLocation;
  readonly fields: readonly {
    readonly name: string;
    readonly value:
      | { readonly kind: 'unknown' }
      | { readonly kind: 'known'; readonly value: string | number | boolean | null };
  }[];
}
type Code = 'missing-field' | 'extra-field' | 'unknown-value' | 'type-mismatch' | 'unknown-event';
export interface StructuredLogDiagnostic {
  readonly code: Code;
  readonly event: string;
  readonly field?: string;
  readonly location: LogLocation;
}

const LIMIT = 1000;
const FIELD_LIMIT = 10000;
const DIAGNOSTIC_LIMIT = 20000;
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(value);
}
function validLocation(location: LogLocation): boolean {
  return (
    !!location &&
    typeof location.path === 'string' &&
    location.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(location.path) &&
    Number.isSafeInteger(location.line) &&
    location.line > 0
  );
}
function fail(): never {
  throw new Error('invalid input');
}

/** Caller binds contract, event inventory and locations to a reviewed snapshot. */
export function validateStructuredLogContract(
  contract: StructuredLogContract,
  events: readonly NormalizedLogEvent[],
): {
  readonly validatorVersion: typeof STRUCTURED_LOG_VALIDATOR_VERSION;
  readonly contractVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly StructuredLogDiagnostic[];
} {
  if (
    !contract ||
    typeof contract.version !== 'string' ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > LIMIT ||
    !Array.isArray(events) ||
    events.length > LIMIT
  )
    fail();
  const definitions = new Map<string, Map<string, LogFieldContract>>();
  let fieldCount = 0;
  for (const definition of contract.events) {
    if (
      !definition ||
      !identifier(definition.name) ||
      definitions.has(definition.name) ||
      !Array.isArray(definition.fields)
    )
      fail();
    fieldCount += definition.fields.length;
    if (fieldCount > FIELD_LIMIT) fail();
    const fields = new Map<string, LogFieldContract>();
    for (const field of definition.fields) {
      if (
        !field ||
        !identifier(field.name) ||
        fields.has(field.name) ||
        !['string', 'number', 'boolean'].includes(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      )
        fail();
      fields.set(field.name, field);
    }
    definitions.set(definition.name, fields);
  }
  const diagnostics: StructuredLogDiagnostic[] = [];
  for (const event of events) {
    if (
      !event ||
      !identifier(event.type) ||
      !validLocation(event.location) ||
      !Array.isArray(event.fields)
    )
      fail();
    fieldCount += event.fields.length;
    if (fieldCount > FIELD_LIMIT) fail();
    const fields = new Map<string, NormalizedLogEvent['fields'][number]['value']>();
    for (const field of event.fields) {
      if (
        !field ||
        !identifier(field.name) ||
        fields.has(field.name) ||
        !field.value ||
        !['unknown', 'known'].includes(field.value.kind)
      )
        fail();
      if (field.value.kind === 'known') {
        const value = field.value.value;
        if (
          value !== null &&
          !(
            typeof value === 'boolean' ||
            (typeof value === 'number' && Number.isFinite(value)) ||
            (typeof value === 'string' && value.length <= 100000)
          )
        )
          fail();
      }
      fields.set(field.name, field.value);
    }
    const location = { path: event.location.path, line: event.location.line };
    const emit = (code: Code, field?: string) => {
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code,
        event: event.type,
        ...(field === undefined ? {} : { field }),
        location,
      });
    };
    const expected = definitions.get(event.type);
    if (!expected) {
      emit('unknown-event');
      continue;
    }
    for (const [name, rule] of expected) {
      const value = fields.get(name);
      if (!value) {
        if (rule.required) emit('missing-field', name);
        continue;
      }
      if (value.kind === 'unknown') emit('unknown-value', name);
      else if (value.value === null ? !rule.nullable : typeof value.value !== rule.type)
        emit('type-mismatch', name);
    }
    for (const name of fields.keys()) if (!expected.has(name)) emit('extra-field', name);
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  diagnostics.sort(
    (a, b) =>
      compare(a.location.path, b.location.path) ||
      a.location.line - b.location.line ||
      compare(a.event, b.event) ||
      compare(a.field ?? '', b.field ?? '') ||
      compare(a.code, b.code),
  );
  return {
    validatorVersion: STRUCTURED_LOG_VALIDATOR_VERSION,
    contractVersion: contract.version,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
