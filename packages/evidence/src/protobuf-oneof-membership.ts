/** Comparison of caller-normalized protobuf oneof membership; no files or tools are run. */
export const PROTOBUF_ONEOF_MEMBERSHIP_VERSION = '1.0.0';

export type ProtobufOneofInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufOneofSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufOneofField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  /** Omit for a field outside an explicit oneof. Group names are not compared. */
  readonly oneof?: string;
  /** Set for fields in the compiler-generated proto3 optional oneof. */
  readonly syntheticOptionalOneof?: boolean;
  /** Set when descriptor resolution cannot establish this field's membership. */
  readonly unresolved?: boolean;
  readonly source?: ProtobufOneofSourceRef;
}

export interface ProtobufOneofMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufOneofField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufOneofSourceRef;
}

export interface ProtobufOneofInventory {
  readonly status: ProtobufOneofInventoryStatus;
  readonly messages: readonly ProtobufOneofMessage[];
}

export type ProtobufOneofMembershipDiagnostic =
  | {
      readonly code: 'changed-oneof-membership';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly beforePeers: readonly number[];
      readonly afterPeers: readonly number[];
      readonly beforeSource?: ProtobufOneofSourceRef;
      readonly afterSource?: ProtobufOneofSourceRef;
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
      readonly source?: ProtobufOneofSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-field';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufOneofSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufOneofMembershipResult {
  readonly validatorVersion: typeof PROTOBUF_ONEOF_MEMBERSHIP_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufOneofMembershipDiagnostic[];
}

interface CleanField extends ProtobufOneofField {
  readonly source?: ProtobufOneofSourceRef;
}
interface CleanMessage {
  readonly fields: Map<number, CleanField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufOneofSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufOneofInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_NUMBER = 536870911;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufOneofSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    !SOURCE_RE.test(file) ||
    file.length > 512 ||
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
  let total = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const message = messages[i];
    if (!plain(message)) return invalid();
    const { fullName, fields, incomplete, source } = message;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    total += fields.length;
    if (total > MAX_FIELDS) return invalid();
    const fieldMap = new Map<number, CleanField>();
    const groups = new Map<string, { synthetic: boolean; numbers: number[] }>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = fields[j];
      if (!plain(field)) return invalid();
      const { number, name, type, oneof, syntheticOptionalOneof, unresolved } = field;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length > 256 ||
        !/^(?:[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|map<[A-Za-z0-9_]+,\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*>)$/.test(
          type,
        ) ||
        (oneof !== undefined && (typeof oneof !== 'string' || !FIELD_NAME_RE.test(oneof))) ||
        (syntheticOptionalOneof !== undefined && typeof syntheticOptionalOneof !== 'boolean') ||
        (unresolved !== undefined && typeof unresolved !== 'boolean') ||
        (syntheticOptionalOneof === true && oneof === undefined)
      )
        return invalid();
      if (fieldMap.has(number)) return invalid();
      const cleanSource = sourceRef(field.source);
      const clean: CleanField = {
        number,
        name,
        type,
        ...(oneof === undefined ? {} : { oneof }),
        ...(syntheticOptionalOneof === undefined ? {} : { syntheticOptionalOneof }),
        ...(unresolved === undefined ? {} : { unresolved }),
        ...(cleanSource ? { source: cleanSource } : {}),
      };
      fieldMap.set(number, clean);
      if (oneof !== undefined) {
        const group = groups.get(oneof);
        if (group && group.synthetic !== (syntheticOptionalOneof === true)) return invalid();
        if (group) group.numbers.push(number);
        else groups.set(oneof, { synthetic: syntheticOptionalOneof === true, numbers: [number] });
      }
    }
    const cleanSource = sourceRef(source);
    result.set(fullName, {
      fields: fieldMap,
      incomplete: incomplete ?? false,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }
  return { status, messages: result };
}

function peers(message: CleanMessage, number: number): number[] {
  const field = message.fields.get(number)!;
  if (field.oneof === undefined || field.syntheticOptionalOneof || field.unresolved) return [];
  return [...message.fields.values()]
    .filter(
      (candidate) =>
        candidate.oneof === field.oneof &&
        !candidate.syntheticOptionalOneof &&
        !candidate.unresolved &&
        candidate.number !== number,
    )
    .map((candidate) => candidate.number)
    .sort((a, b) => a - b);
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufOneofMembership(input: {
  readonly before: ProtobufOneofInventory;
  readonly after: ProtobufOneofInventory;
}): ProtobufOneofMembershipResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufOneofMembershipDiagnostic[] = [];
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
      for (const field of [...message.fields.values()].sort((a, b) => a.number - b.number)) {
        if (field.unresolved) {
          inconclusive = true;
          diagnostics.push({
            code: 'unresolved-field',
            fullName,
            fieldNumber: field.number,
            side,
            ...(field.source ? { source: field.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
    if (
      oldMessage.incomplete ||
      newMessage.incomplete ||
      [...oldMessage.fields.values()].some((field) => field.unresolved) ||
      [...newMessage.fields.values()].some((field) => field.unresolved)
    )
      continue;
    for (const number of [...oldMessage.fields.keys()]
      .filter((value) => newMessage.fields.has(value))
      .sort((a, b) => a - b)) {
      const oldField = oldMessage.fields.get(number)!;
      const newField = newMessage.fields.get(number)!;
      if (oldField.type !== newField.type || oldField.unresolved || newField.unresolved) continue;
      const beforePeers = peers(oldMessage, number);
      const afterPeers = peers(newMessage, number);
      const oldGroup =
        oldField.oneof === undefined || oldField.syntheticOptionalOneof
          ? null
          : [number, ...beforePeers];
      const newGroup =
        newField.oneof === undefined || newField.syntheticOptionalOneof
          ? null
          : [number, ...afterPeers];
      if (JSON.stringify(oldGroup) === JSON.stringify(newGroup)) continue;
      diagnostics.push({
        code: 'changed-oneof-membership',
        fullName,
        fieldNumber: number,
        fieldName: newField.name,
        beforePeers,
        afterPeers,
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_ONEOF_MEMBERSHIP_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
