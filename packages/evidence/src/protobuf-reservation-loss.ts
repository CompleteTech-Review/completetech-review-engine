/** Detects loss of protobuf field number protection from caller-normalized inventories. */
export const PROTOBUF_RESERVATION_LOSS_VERSION = '1.0.0';

export type ProtobufReservationLossInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufReservationLossSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufReservationLossInterval {
  readonly start: number;
  readonly end: number;
  readonly source?: ProtobufReservationLossSourceRef;
}

export interface ProtobufReservationLossField {
  readonly number: number;
  readonly source?: ProtobufReservationLossSourceRef;
}

export interface ProtobufReservationLossMessage {
  readonly fullName: string;
  readonly reserved: readonly ProtobufReservationLossInterval[];
  readonly fields: readonly ProtobufReservationLossField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufReservationLossSourceRef;
}

export interface ProtobufReservationLossInventory {
  readonly status: ProtobufReservationLossInventoryStatus;
  readonly messages: readonly ProtobufReservationLossMessage[];
}

export interface ProtobufReservationLoss {
  readonly fullName: string;
  readonly start: number;
  readonly end: number;
  readonly historicalSource?: ProtobufReservationLossSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufReservationLossReuse {
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly historicalSource?: ProtobufReservationLossSourceRef;
  readonly fieldSource?: ProtobufReservationLossSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufReservationLossDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufReservationLossSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufReservationLossResult {
  readonly validatorVersion: typeof PROTOBUF_RESERVATION_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufReservationLossDiagnostic[];
  readonly losses: readonly ProtobufReservationLoss[];
  readonly reusedReservedNumbers: readonly ProtobufReservationLossReuse[];
}

interface CleanMessage {
  readonly fullName: string;
  readonly reserved: readonly ProtobufReservationLossInterval[];
  readonly fields: readonly ProtobufReservationLossField[];
  readonly incomplete: boolean;
  readonly source?: ProtobufReservationLossSourceRef;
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
const sameSource = (
  a?: ProtobufReservationLossSourceRef,
  b?: ProtobufReservationLossSourceRef,
): boolean => a?.file === b?.file && a?.line === b?.line;

function sourceRef(value: unknown): ProtobufReservationLossSourceRef | undefined {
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

function cleanInventory(raw: unknown): {
  status: ProtobufReservationLossInventoryStatus;
  messages: Map<string, CleanMessage>;
} {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const clean = new Map<string, CleanMessage>();
  let totalFields = 0;
  let totalIntervals = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMessage = messages[i];
    if (!plain(rawMessage)) return invalid();
    const { fullName, reserved, fields, incomplete, source } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(reserved) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      clean.has(fullName)
    )
      return invalid();
    totalFields += fields.length;
    totalIntervals += reserved.length;
    if (totalFields > MAX_FIELDS || totalIntervals > MAX_INTERVALS) return invalid();
    const cleanReserved: ProtobufReservationLossInterval[] = [];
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
      const intervalSource = sourceRef(interval.source);
      cleanReserved.push(intervalSource ? { start, end, source: intervalSource } : { start, end });
      previousEnd = end;
    }
    const cleanFields: ProtobufReservationLossField[] = [];
    const seen = new Set<number>();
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
        seen.has(number)
      )
        return invalid();
      seen.add(number);
      const fieldSource = sourceRef(field.source);
      cleanFields.push(fieldSource ? { number, source: fieldSource } : { number });
    }
    cleanFields.sort((a, b) => a.number - b.number);
    const messageSource = sourceRef(source);
    const base = {
      fullName,
      reserved: cleanReserved,
      fields: cleanFields,
      incomplete: incomplete === true,
    };
    clean.set(fullName, messageSource ? { ...base, source: messageSource } : base);
  }
  return { status, messages: clean };
}

function subtract(
  interval: ProtobufReservationLossInterval,
  cuts: readonly { start: number; end: number }[],
): ProtobufReservationLossInterval[] {
  const pieces: ProtobufReservationLossInterval[] = [];
  let cursor = interval.start;
  for (const cut of cuts) {
    if (cut.end < cursor) continue;
    if (cut.start > interval.end) break;
    if (cut.start > cursor)
      pieces.push({
        start: cursor,
        end: Math.min(interval.end, cut.start - 1),
        ...(interval.source ? { source: interval.source } : {}),
      });
    if (cut.end >= interval.end) return pieces;
    cursor = Math.max(cursor, cut.end + 1);
  }
  if (cursor <= interval.end)
    pieces.push({
      start: cursor,
      end: interval.end,
      ...(interval.source ? { source: interval.source } : {}),
    });
  return pieces;
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufReservationLoss(input: {
  readonly before: ProtobufReservationLossInventory;
  readonly after: ProtobufReservationLossInventory;
}): ProtobufReservationLossResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufReservationLossDiagnostic[] = [];
  const losses: ProtobufReservationLoss[] = [];
  const reusedReservedNumbers: ProtobufReservationLossReuse[] = [];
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
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          ...(message.source ? { source: message.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
    const reused: { start: number; end: number }[] = [];
    for (const field of newMessage.fields) {
      const interval = oldMessage.reserved.find(
        ({ start, end }) => start <= field.number && field.number <= end,
      );
      if (!interval) continue;
      reused.push({ start: field.number, end: field.number });
      reusedReservedNumbers.push({
        fullName,
        fieldNumber: field.number,
        ...(interval.source ? { historicalSource: interval.source } : {}),
        ...(field.source ? { fieldSource: field.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
    for (const oldInterval of oldMessage.reserved) {
      const cuts = [
        ...newMessage.reserved.map(({ start, end }) => ({ start, end })),
        ...reused,
      ].sort((a, b) => a.start - b.start);
      for (const piece of subtract(oldInterval, cuts)) {
        const previous = losses[losses.length - 1];
        if (
          previous?.fullName === fullName &&
          previous.end + 1 === piece.start &&
          sameSource(previous.historicalSource, oldInterval.source)
        ) {
          losses[losses.length - 1] = { ...previous, end: piece.end };
        } else {
          losses.push({
            fullName,
            start: piece.start,
            end: piece.end,
            ...(oldInterval.source ? { historicalSource: oldInterval.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: PROTOBUF_RESERVATION_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    losses,
    reusedReservedNumbers,
  };
}
