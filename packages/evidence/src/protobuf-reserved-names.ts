/** Compares caller-normalized protobuf reserved names and fields; no files or tools are run. */
export const PROTOBUF_RESERVED_NAMES_VERSION = '1.0.0';

export type ProtobufNameInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufNameSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufReservedName {
  readonly name: string;
  readonly source?: ProtobufNameSourceRef;
}

export interface ProtobufNamedField {
  readonly number: number;
  readonly name: string;
  readonly source?: ProtobufNameSourceRef;
}

export interface ProtobufNamedMessage {
  readonly fullName: string;
  readonly reservedNames: readonly ProtobufReservedName[];
  readonly fields: readonly ProtobufNamedField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufNameSourceRef;
}

export interface ProtobufReservedNameInventory {
  readonly status: ProtobufNameInventoryStatus;
  readonly messages: readonly ProtobufNamedMessage[];
}

export type ProtobufReservedNameDiagnostic =
  | {
      readonly code: 'reused-reserved-field-name';
      readonly fullName: string;
      readonly fieldName: string;
      readonly fieldNumber: number;
      readonly reservationSource?: ProtobufNameSourceRef;
      readonly fieldSource?: ProtobufNameSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'lost-reserved-field-name';
      readonly fullName: string;
      readonly fieldName: string;
      readonly reservationSource?: ProtobufNameSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'removed-field-name-unreserved';
      readonly fullName: string;
      readonly fieldName: string;
      readonly fieldNumber: number;
      readonly beforeSource?: ProtobufNameSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufNameSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufReservedNamesResult {
  readonly validatorVersion: typeof PROTOBUF_RESERVED_NAMES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufReservedNameDiagnostic[];
}

interface CleanReservedName {
  readonly name: string;
  readonly source?: ProtobufNameSourceRef;
}
interface CleanField {
  readonly number: number;
  readonly name: string;
  readonly source?: ProtobufNameSourceRef;
}
interface CleanMessage {
  readonly fullName: string;
  readonly reservedNames: Map<string, CleanReservedName>;
  readonly fieldsByName: Map<string, CleanField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufNameSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufNameInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_RESERVED_NAMES = 10000;
const MAX_NUMBER = 536870911;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufNameSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 512 ||
    !SOURCE_RE.test(file) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
}

function cleanInventory(raw: unknown): CleanInventory {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();

  const result = new Map<string, CleanMessage>();
  let totalFields = 0;
  let totalReservedNames = 0;

  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMessage = messages[i];
    if (!plain(rawMessage)) return invalid();
    const { fullName, reservedNames, fields, incomplete } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(reservedNames) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();

    totalFields += fields.length;
    totalReservedNames += reservedNames.length;
    if (totalFields > MAX_FIELDS || totalReservedNames > MAX_RESERVED_NAMES) return invalid();

    const reservedMap = new Map<string, CleanReservedName>();
    for (let j = 0; j < reservedNames.length; j++) {
      if (!(j in reservedNames)) return invalid();
      const entry = reservedNames[j];
      if (!plain(entry)) return invalid();
      const { name } = entry;
      if (typeof name !== 'string' || !FIELD_NAME_RE.test(name) || reservedMap.has(name))
        return invalid();
      const source = sourceRef(entry.source);
      reservedMap.set(name, source ? { name, source } : { name });
    }

    const fieldsByName = new Map<string, CleanField>();
    const seenNumbers = new Set<number>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = fields[j];
      if (!plain(field)) return invalid();
      const { number, name } = field;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        seenNumbers.has(number) ||
        fieldsByName.has(name) ||
        reservedMap.has(name)
      )
        return invalid();
      seenNumbers.add(number);
      const source = sourceRef(field.source);
      fieldsByName.set(name, source ? { number, name, source } : { number, name });
    }

    const source = sourceRef(rawMessage.source);
    const base = {
      fullName,
      reservedNames: reservedMap,
      fieldsByName,
      incomplete: incomplete ?? false,
    };
    result.set(fullName, source ? { ...base, source } : base);
  }

  return { status, messages: result };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufReservedNames(input: {
  readonly before: ProtobufReservedNameInventory;
  readonly after: ProtobufReservedNameInventory;
}): ProtobufReservedNamesResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufReservedNameDiagnostic[] = [];
  let inconclusive = false;

  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const names = [...before.messages.keys()].filter((name) => after.messages.has(name)).sort(cmp);
  for (const fullName of names) {
    const oldMessage = before.messages.get(fullName)!;
    const newMessage = after.messages.get(fullName)!;

    for (const [side, message] of [
      ['before', oldMessage],
      ['after', newMessage],
    ] as const) {
      if (message.incomplete) {
        inconclusive = true;
        const notice = {
          code: 'incomplete-message' as const,
          fullName,
          side,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push(message.source ? { ...notice, source: message.source } : notice);
      }
    }

    const afterComplete = after.status === 'complete' && !newMessage.incomplete;

    const reused: CleanField[] = [];
    for (const field of newMessage.fieldsByName.values()) {
      if (oldMessage.reservedNames.has(field.name)) reused.push(field);
    }
    reused.sort((a, b) => cmp(a.name, b.name) || a.number - b.number);
    for (const field of reused) {
      const reserved = oldMessage.reservedNames.get(field.name)!;
      const diagnostic = {
        code: 'reused-reserved-field-name' as const,
        fullName,
        fieldName: field.name,
        fieldNumber: field.number,
        evidenceLevel: 'static_tool' as const,
      };
      const withReservation = reserved.source
        ? { ...diagnostic, reservationSource: reserved.source }
        : diagnostic;
      diagnostics.push(
        field.source ? { ...withReservation, fieldSource: field.source } : withReservation,
      );
    }

    if (afterComplete) {
      const lostReserved = [...oldMessage.reservedNames.keys()]
        .filter((name) => !newMessage.reservedNames.has(name) && !newMessage.fieldsByName.has(name))
        .sort(cmp);
      for (const fieldName of lostReserved) {
        const reserved = oldMessage.reservedNames.get(fieldName)!;
        const diagnostic = {
          code: 'lost-reserved-field-name' as const,
          fullName,
          fieldName,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push(
          reserved.source ? { ...diagnostic, reservationSource: reserved.source } : diagnostic,
        );
      }

      const unreservedRemoved = [...oldMessage.fieldsByName.values()]
        .filter(
          (field) =>
            !newMessage.fieldsByName.has(field.name) && !newMessage.reservedNames.has(field.name),
        )
        .sort((a, b) => cmp(a.name, b.name) || a.number - b.number);
      for (const field of unreservedRemoved) {
        const diagnostic = {
          code: 'removed-field-name-unreserved' as const,
          fullName,
          fieldName: field.name,
          fieldNumber: field.number,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push(field.source ? { ...diagnostic, beforeSource: field.source } : diagnostic);
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_RESERVED_NAMES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
