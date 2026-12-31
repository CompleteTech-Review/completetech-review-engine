/** Offline assessment of protobuf FieldMask dot paths; no files, compilers, or tools are run. */
export const PROTOBUF_FIELD_MASK_PATHS_VERSION = '1.0.0';

export type ProtobufFieldMaskInventoryStatus = 'complete' | 'incomplete' | 'unknown';
export type ProtobufFieldMaskFieldKind = 'scalar' | 'enum' | 'message' | 'map';
export type ProtobufFieldMaskBreakReason =
  'missing-field' | 'repeated-intermediate' | 'non-message-intermediate';

export interface ProtobufFieldMaskSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufFieldMaskField {
  readonly name: string;
  readonly number?: number;
  readonly kind: ProtobufFieldMaskFieldKind;
  readonly repeated: boolean;
  /** Fully qualified target message name; required when kind is 'message'. */
  readonly messageType?: string;
  readonly source?: ProtobufFieldMaskSourceRef;
}

export interface ProtobufFieldMaskMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufFieldMaskField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufFieldMaskSourceRef;
}

export interface ProtobufFieldMaskInventory {
  readonly status: ProtobufFieldMaskInventoryStatus;
  readonly messages: readonly ProtobufFieldMaskMessage[];
}

export interface ProtobufFieldMaskPathEntry {
  readonly rootMessage: string;
  readonly path: string;
  readonly source?: ProtobufFieldMaskSourceRef;
}

export interface ProtobufFieldMaskPathsInput {
  readonly before: ProtobufFieldMaskInventory;
  readonly after: ProtobufFieldMaskInventory;
  readonly paths: readonly ProtobufFieldMaskPathEntry[];
}

export interface ProtobufFieldMaskBrokenDiagnostic {
  readonly code: 'broken-field-mask-path';
  readonly rootMessage: string;
  readonly path: string;
  readonly segment: string;
  readonly segmentIndex: number;
  readonly parentMessage: string;
  readonly reason: ProtobufFieldMaskBreakReason;
  readonly pathSource?: ProtobufFieldMaskSourceRef;
  readonly afterSource?: ProtobufFieldMaskSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufFieldMaskNotice =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-root-message';
      readonly side: 'before' | 'after';
      readonly rootMessage: string;
      readonly path: string;
      readonly pathSource?: ProtobufFieldMaskSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-descriptor' | 'incomplete-message';
      readonly side: 'before' | 'after';
      readonly rootMessage: string;
      readonly path: string;
      readonly messageFullName: string;
      readonly segment: string;
      readonly segmentIndex: number;
      readonly pathSource?: ProtobufFieldMaskSourceRef;
      readonly source?: ProtobufFieldMaskSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldMaskPathsResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_MASK_PATHS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly (ProtobufFieldMaskNotice | ProtobufFieldMaskBrokenDiagnostic)[];
}

interface CleanMessage {
  readonly fullName: string;
  readonly fieldsByName: Map<string, ProtobufFieldMaskField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufFieldMaskSourceRef;
}

interface CleanInventory {
  readonly status: ProtobufFieldMaskInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

interface CleanPathEntry {
  readonly rootMessage: string;
  readonly path: string;
  readonly segments: readonly string[];
  readonly source?: ProtobufFieldMaskSourceRef;
}

type WalkOutcome =
  | { readonly outcome: 'valid' }
  | {
      readonly outcome: 'invalid';
      readonly segmentIndex: number;
      readonly segment: string;
      readonly messageFullName: string;
      readonly reason: ProtobufFieldMaskBreakReason;
      readonly fieldSource?: ProtobufFieldMaskSourceRef;
    }
  | {
      readonly outcome: 'inconclusive';
      readonly code: 'missing-descriptor' | 'incomplete-message';
      readonly segmentIndex: number;
      readonly segment: string;
      readonly messageFullName: string;
      readonly source?: ProtobufFieldMaskSourceRef;
    };

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_PATHS = 1000;
const MAX_PATH_SEGMENTS = 32;
const MAX_PATH_LENGTH = 512;
const MAX_TOTAL_SEGMENTS = 10000;
const MAX_FIELD_NUMBER = 536870911;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isKind = (value: unknown): value is ProtobufFieldMaskFieldKind =>
  value === 'scalar' || value === 'enum' || value === 'message' || value === 'map';

function sourceRef(value: unknown): ProtobufFieldMaskSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length < 1 ||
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
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMsg = messages[i];
    if (!plain(rawMsg)) return invalid();
    const { fullName, fields, incomplete, source } = rawMsg;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    totalFields += fields.length;
    if (totalFields > MAX_FIELDS) return invalid();
    const fieldsByName = new Map<string, ProtobufFieldMaskField>();
    const seenNumbers = new Set<number>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const rawField = fields[j];
      if (!plain(rawField)) return invalid();
      const { name, number, kind, repeated, messageType } = rawField;
      if (
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        fieldsByName.has(name) ||
        !isKind(kind) ||
        typeof repeated !== 'boolean'
      )
        return invalid();
      if (number !== undefined) {
        if (
          typeof number !== 'number' ||
          !Number.isSafeInteger(number) ||
          number < 1 ||
          number > MAX_FIELD_NUMBER ||
          (number >= 19000 && number <= 19999) ||
          seenNumbers.has(number)
        )
          return invalid();
        seenNumbers.add(number);
      }
      if (kind === 'message') {
        if (
          typeof messageType !== 'string' ||
          messageType.length > 256 ||
          !FULL_NAME_RE.test(messageType)
        )
          return invalid();
      } else if (messageType !== undefined) {
        return invalid();
      }
      const fieldSource = sourceRef(rawField.source);
      const cleanField: ProtobufFieldMaskField = {
        name,
        kind,
        repeated,
        ...(number !== undefined ? { number } : {}),
        ...(kind === 'message' ? { messageType: messageType as string } : {}),
        ...(fieldSource ? { source: fieldSource } : {}),
      };
      fieldsByName.set(name, cleanField);
    }
    const msgSource = sourceRef(source);
    result.set(fullName, {
      fullName,
      fieldsByName,
      incomplete: incomplete ?? false,
      ...(msgSource ? { source: msgSource } : {}),
    });
  }
  return { status, messages: result };
}

function cleanPaths(raw: unknown): CleanPathEntry[] {
  if (!Array.isArray(raw) || raw.length > MAX_PATHS) return invalid();
  const seen = new Set<string>();
  const entries: CleanPathEntry[] = [];
  let totalSegments = 0;
  for (let i = 0; i < raw.length; i++) {
    if (!(i in raw)) return invalid();
    const item = raw[i];
    if (!plain(item)) return invalid();
    const { rootMessage, path } = item;
    if (
      typeof rootMessage !== 'string' ||
      rootMessage.length > 256 ||
      !FULL_NAME_RE.test(rootMessage) ||
      typeof path !== 'string' ||
      path.length < 1 ||
      path.length > MAX_PATH_LENGTH
    )
      return invalid();
    const segments = path.split('.');
    if (segments.length < 1 || segments.length > MAX_PATH_SEGMENTS) return invalid();
    for (const seg of segments) {
      if (!FIELD_NAME_RE.test(seg)) return invalid();
    }
    totalSegments += segments.length;
    if (totalSegments > MAX_TOTAL_SEGMENTS) return invalid();
    const key = `${rootMessage}\0${path}`;
    if (seen.has(key)) return invalid();
    seen.add(key);
    const pathSource = sourceRef(item.source);
    entries.push({
      rootMessage,
      path,
      segments,
      ...(pathSource ? { source: pathSource } : {}),
    });
  }
  entries.sort((a, b) => cmp(a.rootMessage, b.rootMessage) || cmp(a.path, b.path));
  return entries;
}

function walkPath(
  inventory: CleanInventory,
  rootMessage: string,
  segments: readonly string[],
): WalkOutcome {
  let currentName = rootMessage;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const msg = inventory.messages.get(currentName);
    if (!msg) {
      return {
        outcome: 'inconclusive',
        code: 'missing-descriptor',
        segmentIndex: i,
        segment,
        messageFullName: currentName,
      };
    }
    if (msg.incomplete) {
      return {
        outcome: 'inconclusive',
        code: 'incomplete-message',
        segmentIndex: i,
        segment,
        messageFullName: currentName,
        ...(msg.source ? { source: msg.source } : {}),
      };
    }
    const field = msg.fieldsByName.get(segment);
    if (!field) {
      if (inventory.status !== 'complete') {
        return {
          outcome: 'inconclusive',
          code: 'incomplete-message',
          segmentIndex: i,
          segment,
          messageFullName: currentName,
          ...(msg.source ? { source: msg.source } : {}),
        };
      }
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageFullName: currentName,
        reason: 'missing-field',
      };
    }
    const isTerminal = i === segments.length - 1;
    if (isTerminal) {
      return { outcome: 'valid' };
    }
    if (field.repeated) {
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageFullName: currentName,
        reason: 'repeated-intermediate',
        ...(field.source ? { fieldSource: field.source } : {}),
      };
    }
    if (field.kind !== 'message' || !field.messageType) {
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageFullName: currentName,
        reason: 'non-message-intermediate',
        ...(field.source ? { fieldSource: field.source } : {}),
      };
    }
    currentName = field.messageType;
  }
  return { outcome: 'valid' };
}

/** Caller must authenticate and bind both inventories and paths to the intended revisions. */
export function diffProtobufFieldMaskPaths(
  input: ProtobufFieldMaskPathsInput,
): ProtobufFieldMaskPathsResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const paths = cleanPaths(input.paths);

  const diagnostics: (ProtobufFieldMaskNotice | ProtobufFieldMaskBrokenDiagnostic)[] = [];
  let inconclusive = false;

  for (const [side, inv] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inv.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inv.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  for (const entry of paths) {
    const hasBeforeRoot = before.messages.has(entry.rootMessage);
    const hasAfterRoot = after.messages.has(entry.rootMessage);
    if (!hasBeforeRoot || !hasAfterRoot) {
      inconclusive = true;
      if (!hasBeforeRoot) {
        diagnostics.push({
          code: 'missing-root-message',
          side: 'before',
          rootMessage: entry.rootMessage,
          path: entry.path,
          ...(entry.source ? { pathSource: entry.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
      if (!hasAfterRoot) {
        diagnostics.push({
          code: 'missing-root-message',
          side: 'after',
          rootMessage: entry.rootMessage,
          path: entry.path,
          ...(entry.source ? { pathSource: entry.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }

    const beforeWalk = walkPath(before, entry.rootMessage, entry.segments);
    const afterWalk = walkPath(after, entry.rootMessage, entry.segments);

    if (beforeWalk.outcome === 'inconclusive' || afterWalk.outcome === 'inconclusive') {
      inconclusive = true;
      if (beforeWalk.outcome === 'inconclusive') {
        diagnostics.push({
          code: beforeWalk.code,
          side: 'before',
          rootMessage: entry.rootMessage,
          path: entry.path,
          messageFullName: beforeWalk.messageFullName,
          segment: beforeWalk.segment,
          segmentIndex: beforeWalk.segmentIndex,
          ...(entry.source ? { pathSource: entry.source } : {}),
          ...(beforeWalk.source ? { source: beforeWalk.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
      if (afterWalk.outcome === 'inconclusive') {
        diagnostics.push({
          code: afterWalk.code,
          side: 'after',
          rootMessage: entry.rootMessage,
          path: entry.path,
          messageFullName: afterWalk.messageFullName,
          segment: afterWalk.segment,
          segmentIndex: afterWalk.segmentIndex,
          ...(entry.source ? { pathSource: entry.source } : {}),
          ...(afterWalk.source ? { source: afterWalk.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }

    if (beforeWalk.outcome === 'valid' && afterWalk.outcome === 'invalid') {
      diagnostics.push({
        code: 'broken-field-mask-path',
        rootMessage: entry.rootMessage,
        path: entry.path,
        segment: afterWalk.segment,
        segmentIndex: afterWalk.segmentIndex,
        parentMessage: afterWalk.messageFullName,
        reason: afterWalk.reason,
        ...(entry.source ? { pathSource: entry.source } : {}),
        ...(afterWalk.fieldSource ? { afterSource: afterWalk.fieldSource } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: PROTOBUF_FIELD_MASK_PATHS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
