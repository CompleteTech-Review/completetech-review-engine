/** Compares caller-normalized protobuf reservations and fields; no files or tools are run. */
export const PROTOBUF_NUMBER_RESERVATIONS_VERSION = '1.0.0';

export type ProtobufNumberInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufNumberSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufReservedNumberInterval {
  /** Inclusive protobuf field number. A singleton has equal start and end. */
  readonly start: number;
  /** Inclusive protobuf field number. */
  readonly end: number;
  readonly source?: ProtobufNumberSourceRef;
}

export interface ProtobufNumberField {
  readonly number: number;
  readonly source?: ProtobufNumberSourceRef;
}

export interface ProtobufNumberMessage {
  readonly fullName: string;
  readonly reserved: readonly ProtobufReservedNumberInterval[];
  readonly fields: readonly ProtobufNumberField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufNumberSourceRef;
}

export interface ProtobufNumberInventory {
  readonly status: ProtobufNumberInventoryStatus;
  readonly messages: readonly ProtobufNumberMessage[];
}

export type ProtobufNumberReservationDiagnostic =
  | {
      readonly code: 'reused-reserved-field-number';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly reservationSource?: ProtobufNumberSourceRef;
      readonly fieldSource?: ProtobufNumberSourceRef;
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
      readonly source?: ProtobufNumberSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufNumberReservationsResult {
  readonly validatorVersion: typeof PROTOBUF_NUMBER_RESERVATIONS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufNumberReservationDiagnostic[];
}

interface CleanInterval {
  readonly start: number;
  readonly end: number;
  readonly source?: ProtobufNumberSourceRef;
}
interface CleanField {
  readonly number: number;
  readonly source?: ProtobufNumberSourceRef;
}
interface CleanMessage {
  readonly fullName: string;
  readonly reserved: readonly CleanInterval[];
  readonly fields: readonly CleanField[];
  readonly incomplete: boolean;
  readonly source?: ProtobufNumberSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufNumberInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_INTERVALS = 10000;
const MAX_NUMBER = 536870911;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufNumberSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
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
  let totalIntervals = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMessage = messages[i];
    if (!plain(rawMessage)) return invalid();
    const { fullName, reserved, fields, incomplete } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(reserved) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    totalFields += fields.length;
    totalIntervals += reserved.length;
    if (totalFields > MAX_FIELDS || totalIntervals > MAX_INTERVALS) return invalid();

    const cleanIntervals: CleanInterval[] = [];
    let previousEnd = 0;
    for (let j = 0; j < reserved.length; j++) {
      if (!(j in reserved)) return invalid();
      const interval = reserved[j];
      if (!plain(interval)) return invalid();
      const { start, end } = interval;
      if (
        typeof start !== 'number' ||
        !Number.isSafeInteger(start) ||
        start < 1 ||
        start > MAX_NUMBER ||
        typeof end !== 'number' ||
        !Number.isSafeInteger(end) ||
        end < start ||
        end > MAX_NUMBER ||
        start <= previousEnd
      )
        return invalid();
      const source = sourceRef(interval.source);
      cleanIntervals.push(source ? { start, end, source } : { start, end });
      previousEnd = end;
    }

    const cleanFields: CleanField[] = [];
    const seenFields = new Set<number>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = fields[j];
      if (!plain(field)) return invalid();
      const { number } = field;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        seenFields.has(number)
      )
        return invalid();
      seenFields.add(number);
      const source = sourceRef(field.source);
      cleanFields.push(source ? { number, source } : { number });
    }
    cleanFields.sort((a, b) => a.number - b.number);
    const source = sourceRef(rawMessage.source);
    const base = {
      fullName,
      reserved: cleanIntervals,
      fields: cleanFields,
      incomplete: incomplete ?? false,
    };
    result.set(fullName, source ? { ...base, source } : base);
  }
  return { status, messages: result };
}

function containingInterval(
  intervals: readonly CleanInterval[],
  number: number,
): CleanInterval | undefined {
  let low = 0;
  let high = intervals.length - 1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const interval = intervals[middle]!;
    if (number < interval.start) high = middle - 1;
    else if (number > interval.end) low = middle + 1;
    else return interval;
  }
  return undefined;
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufNumberReservations(input: {
  readonly before: ProtobufNumberInventory;
  readonly after: ProtobufNumberInventory;
}): ProtobufNumberReservationsResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufNumberReservationDiagnostic[] = [];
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
    for (const field of newMessage.fields) {
      const interval = containingInterval(oldMessage.reserved, field.number);
      if (!interval) continue;
      const diagnostic = {
        code: 'reused-reserved-field-number' as const,
        fullName,
        fieldNumber: field.number,
        evidenceLevel: 'static_tool' as const,
      };
      const withReservation = interval.source
        ? { ...diagnostic, reservationSource: interval.source }
        : diagnostic;
      diagnostics.push(
        field.source ? { ...withReservation, fieldSource: field.source } : withReservation,
      );
    }
  }
  return {
    validatorVersion: PROTOBUF_NUMBER_RESERVATIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
