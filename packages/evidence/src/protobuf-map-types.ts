/** Focused comparison of caller-normalized protobuf map descriptors; no files or tools are run. */
export const PROTOBUF_MAP_TYPES_VERSION = '1.0.0';

export type ProtobufMapInventoryStatus = 'complete' | 'incomplete' | 'unknown';
export interface ProtobufMapSourceRef {
  readonly file: string;
  readonly line: number;
}
export interface ProtobufMapType {
  readonly kind: 'scalar' | 'message';
  /** A protobuf scalar name, or the resolved fully qualified message name. */
  readonly identity: string;
}
export interface ProtobufMapField {
  readonly fullName: string;
  readonly fieldNumber: number;
  /** Fully qualified generated synthetic entry name. */
  readonly entryName: string;
  readonly keyType: string;
  readonly valueType: ProtobufMapType;
  readonly source?: ProtobufMapSourceRef;
}
export interface ProtobufMapInventory {
  readonly status: ProtobufMapInventoryStatus;
  readonly maps: readonly ProtobufMapField[];
}
export type ProtobufMapTypeDiagnostic =
  | {
      readonly code: 'changed-map-key-type';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly beforeType: string;
      readonly afterType: string;
      readonly beforeSource?: ProtobufMapSourceRef;
      readonly afterSource?: ProtobufMapSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-map-value-type';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly beforeType: ProtobufMapType;
      readonly afterType: ProtobufMapType;
      readonly beforeSource?: ProtobufMapSourceRef;
      readonly afterSource?: ProtobufMapSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'map-inventory-incomplete' | 'map-inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufMapTypesResult {
  readonly validatorVersion: typeof PROTOBUF_MAP_TYPES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufMapTypeDiagnostic[];
}

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const MAP_KEY_TYPES = new Set([
  'int32',
  'int64',
  'uint32',
  'uint64',
  'sint32',
  'sint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'bool',
  'string',
]);
const MAP_VALUE_SCALARS = new Set([...MAP_KEY_TYPES, 'double', 'float', 'bytes']);
const MAX_MAPS = 10000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function source(raw: unknown): ProtobufMapSourceRef | undefined {
  if (raw === undefined) return undefined;
  if (
    !object(raw) ||
    typeof raw.file !== 'string' ||
    raw.file.length > 512 ||
    !FILE_RE.test(raw.file) ||
    typeof raw.line !== 'number' ||
    !Number.isSafeInteger(raw.line) ||
    raw.line < 1
  )
    return invalid();
  return { file: raw.file, line: raw.line };
}
function valueType(raw: unknown): ProtobufMapType {
  if (
    !object(raw) ||
    (raw.kind !== 'scalar' && raw.kind !== 'message') ||
    typeof raw.identity !== 'string'
  )
    return invalid();
  if (raw.kind === 'scalar') {
    if (!MAP_VALUE_SCALARS.has(raw.identity)) return invalid();
  } else if (!FULL_NAME_RE.test(raw.identity)) return invalid();
  return { kind: raw.kind, identity: raw.identity };
}
function normalize(raw: unknown): {
  status: ProtobufMapInventoryStatus;
  maps: Map<string, ProtobufMapField>;
} {
  if (
    !object(raw) ||
    !['complete', 'incomplete', 'unknown'].includes(String(raw.status)) ||
    !Array.isArray(raw.maps) ||
    raw.maps.length > MAX_MAPS
  )
    return invalid();
  const status = raw.status as ProtobufMapInventoryStatus;
  const maps = new Map<string, ProtobufMapField>();
  for (let i = 0; i < raw.maps.length; i++) {
    if (!(i in raw.maps)) return invalid();
    const item = raw.maps[i];
    if (
      !object(item) ||
      typeof item.fullName !== 'string' ||
      !FULL_NAME_RE.test(item.fullName) ||
      typeof item.fieldNumber !== 'number' ||
      !Number.isSafeInteger(item.fieldNumber) ||
      item.fieldNumber < 1 ||
      item.fieldNumber > 536870911 ||
      (item.fieldNumber >= 19000 && item.fieldNumber <= 19999) ||
      typeof item.entryName !== 'string' ||
      !FULL_NAME_RE.test(item.entryName) ||
      typeof item.keyType !== 'string' ||
      !MAP_KEY_TYPES.has(item.keyType)
    )
      return invalid();
    const key = `${item.fullName}\0${item.fieldNumber}`;
    if (maps.has(key)) return invalid();
    const cleanSource = source(item.source);
    const clean: ProtobufMapField = {
      fullName: item.fullName,
      fieldNumber: item.fieldNumber,
      entryName: item.entryName,
      keyType: item.keyType,
      valueType: valueType(item.valueType),
      ...(cleanSource ? { source: cleanSource } : {}),
    };
    maps.set(key, clean);
  }
  return { status, maps };
}

/** Caller must bind both inventories to the intended revisions and resolve message identities. */
export function diffProtobufMapTypes(input: {
  readonly before: ProtobufMapInventory;
  readonly after: ProtobufMapInventory;
}): ProtobufMapTypesResult {
  if (!object(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: ProtobufMapTypeDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'map-inventory-unknown' : 'map-inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const keys = [...before.maps.keys()]
    .filter((key) => after.maps.has(key))
    .sort((a, b) => {
      const [am, an] = a.split('\0');
      const [bm, bn] = b.split('\0');
      return cmp(am!, bm!) || Number(an) - Number(bn);
    });
  for (const key of keys) {
    const oldMap = before.maps.get(key)!;
    const newMap = after.maps.get(key)!;
    if (oldMap.entryName !== newMap.entryName) continue;
    if (oldMap.keyType !== newMap.keyType)
      diagnostics.push({
        code: 'changed-map-key-type',
        fullName: oldMap.fullName,
        fieldNumber: oldMap.fieldNumber,
        beforeType: oldMap.keyType,
        afterType: newMap.keyType,
        ...(oldMap.source ? { beforeSource: oldMap.source } : {}),
        ...(newMap.source ? { afterSource: newMap.source } : {}),
        evidenceLevel: 'static_tool',
      });
    if (
      oldMap.valueType.kind !== newMap.valueType.kind ||
      oldMap.valueType.identity !== newMap.valueType.identity
    )
      diagnostics.push({
        code: 'changed-map-value-type',
        fullName: oldMap.fullName,
        fieldNumber: oldMap.fieldNumber,
        beforeType: oldMap.valueType,
        afterType: newMap.valueType,
        ...(oldMap.source ? { beforeSource: oldMap.source } : {}),
        ...(newMap.source ? { afterSource: newMap.source } : {}),
        evidenceLevel: 'static_tool',
      });
  }
  return {
    validatorVersion: PROTOBUF_MAP_TYPES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
