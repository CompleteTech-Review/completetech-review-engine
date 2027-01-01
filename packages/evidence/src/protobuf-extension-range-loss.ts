/** Compares caller-normalized protobuf extension ranges; no files or tools are run. */
export const PROTOBUF_EXTENSION_RANGE_LOSS_VERSION = '1.0.0';

export type ProtobufExtensionRangeInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufExtensionRangeSourceRef {
  readonly file: string;
  readonly line: number;
}

/** Protobuf extension ranges use half-open endpoints: [start, end). */
export interface ProtobufExtensionRange {
  readonly start: number;
  readonly end: number;
  readonly source?: ProtobufExtensionRangeSourceRef;
}

export interface ProtobufExtensionRangeMessage {
  readonly fullName: string;
  readonly extensionRanges: readonly ProtobufExtensionRange[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufExtensionRangeSourceRef;
}

export interface ProtobufExtensionRangeInventory {
  readonly status: ProtobufExtensionRangeInventoryStatus;
  readonly messages: readonly ProtobufExtensionRangeMessage[];
}

export type ProtobufExtensionRangeLossDiagnostic =
  | {
      readonly code: 'removed-extension-range';
      readonly fullName: string;
      readonly start: number;
      readonly end: number;
      readonly beforeSource?: ProtobufExtensionRangeSourceRef;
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
      readonly source?: ProtobufExtensionRangeSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufExtensionRangeLossResult {
  readonly validatorVersion: typeof PROTOBUF_EXTENSION_RANGE_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufExtensionRangeLossDiagnostic[];
}

interface SourceSegment {
  readonly start: number;
  readonly end: number;
  readonly source?: ProtobufExtensionRangeSourceRef;
}
interface CleanRange extends ProtobufExtensionRange {
  readonly origins: readonly SourceSegment[];
}
interface CleanMessage {
  readonly fullName: string;
  readonly extensionRanges: readonly CleanRange[];
  readonly incomplete: boolean;
  readonly source?: ProtobufExtensionRangeSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufExtensionRangeInventoryStatus;
  readonly messages: ReadonlyMap<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_RANGES = 10000;
const MAX_NUMBER_EXCLUSIVE = 536870912;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function cleanSource(value: unknown): ProtobufExtensionRangeSourceRef | undefined {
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

function normalizeCoverage(ranges: readonly CleanRange[]): CleanRange[] {
  const sorted = ranges.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const normalized: CleanRange[] = [];
  for (const range of sorted) {
    const previous = normalized.at(-1);
    if (previous && range.start <= previous.end) {
      const newOriginStart = Math.max(previous.end, range.start);
      const origins =
        newOriginStart < range.end
          ? [
              ...previous.origins,
              {
                start: newOriginStart,
                end: range.end,
                ...(range.source ? { source: range.source } : {}),
              },
            ]
          : previous.origins;
      normalized[normalized.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, range.end),
        origins,
        ...(previous.source ? { source: previous.source } : {}),
      };
    } else {
      normalized.push(range);
    }
  }
  return normalized;
}

function cleanInventory(raw: unknown): CleanInventory {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const result = new Map<string, CleanMessage>();
  let totalRanges = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const item = messages[i];
    if (!plain(item)) return invalid();
    const { fullName, extensionRanges, incomplete } = item;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(extensionRanges) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    totalRanges += extensionRanges.length;
    if (totalRanges > MAX_RANGES) return invalid();
    const ranges: CleanRange[] = [];
    for (let j = 0; j < extensionRanges.length; j++) {
      if (!(j in extensionRanges)) return invalid();
      const range = extensionRanges[j];
      if (!plain(range)) return invalid();
      const { start, end } = range;
      if (
        typeof start !== 'number' ||
        !Number.isSafeInteger(start) ||
        start < 1 ||
        start >= MAX_NUMBER_EXCLUSIVE ||
        typeof end !== 'number' ||
        !Number.isSafeInteger(end) ||
        end <= start ||
        end > MAX_NUMBER_EXCLUSIVE
      )
        return invalid();
      const source = cleanSource(range.source);
      const origin = source ? { start, end, source } : { start, end };
      ranges.push({ ...origin, origins: [origin] });
    }
    const source = cleanSource(item.source);
    const cleanMessage = {
      fullName,
      extensionRanges: normalizeCoverage(ranges),
      incomplete: incomplete ?? false,
      ...(source ? { source } : {}),
    };
    result.set(fullName, cleanMessage);
  }
  return { status, messages: result };
}

function removedSpans(before: readonly CleanRange[], after: readonly CleanRange[]): CleanRange[] {
  const removed: CleanRange[] = [];
  const emit = (start: number, end: number, range: CleanRange): void => {
    for (const origin of range.origins) {
      const segmentStart = Math.max(start, origin.start);
      const segmentEnd = Math.min(end, origin.end);
      if (segmentStart < segmentEnd)
        removed.push({
          start: segmentStart,
          end: segmentEnd,
          origins: [origin],
          ...(origin.source ? { source: origin.source } : {}),
        });
    }
  };
  let afterIndex = 0;
  for (const oldRange of before) {
    let cursor = oldRange.start;
    while (afterIndex < after.length && after[afterIndex]!.end <= cursor) afterIndex++;
    let index = afterIndex;
    while (index < after.length && after[index]!.start < oldRange.end) {
      const retained = after[index]!;
      if (retained.start > cursor) {
        const end = Math.min(retained.start, oldRange.end);
        emit(cursor, end, oldRange);
      }
      cursor = Math.max(cursor, retained.end);
      if (cursor >= oldRange.end) break;
      index++;
    }
    if (cursor < oldRange.end) emit(cursor, oldRange.end, oldRange);
    afterIndex = index;
  }
  return removed;
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufExtensionRangeLoss(input: {
  readonly before: ProtobufExtensionRangeInventory;
  readonly after: ProtobufExtensionRangeInventory;
}): ProtobufExtensionRangeLossResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufExtensionRangeLossDiagnostic[] = [];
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
  const names = [...before.messages.keys()]
    .filter((name) => after.messages.has(name))
    .sort(compareText);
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
    if (
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      oldMessage.incomplete ||
      newMessage.incomplete
    )
      continue;
    for (const span of removedSpans(oldMessage.extensionRanges, newMessage.extensionRanges)) {
      diagnostics.push({
        code: 'removed-extension-range',
        fullName,
        start: span.start,
        end: span.end,
        ...(span.source ? { beforeSource: span.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_EXTENSION_RANGE_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
