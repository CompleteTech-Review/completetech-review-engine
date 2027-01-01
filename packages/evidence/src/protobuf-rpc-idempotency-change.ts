import {
  diffProtobufRpcs,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export type { ProtobufServiceInventory, ProtobufSourceRef };

/** Explicit google.protobuf.MethodOptions.IdempotencyLevel values. */
export type ProtobufIdempotencyLevel = 'IDEMPOTENCY_UNKNOWN' | 'IDEMPOTENT' | 'NO_SIDE_EFFECTS';

export interface ProtobufIdempotencyMethod {
  readonly fullName: string;
  readonly methodName: string;
  /** Omission means the option was not observed; on a complete descriptor it means UNKNOWN. */
  readonly idempotencyLevel?: ProtobufIdempotencyLevel;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufIdempotencyInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly methods: readonly ProtobufIdempotencyMethod[];
}

export const PROTOBUF_RPC_IDEMPOTENCY_CHANGE_VERSION = '1.0.0';

export interface ProtobufIdempotencyLoss {
  readonly code: 'idempotency-guarantee-lost';
  readonly fullName: string;
  readonly methodName: string;
  readonly beforeLevel: 'NO_SIDE_EFFECTS' | 'IDEMPOTENT';
  readonly afterLevel: ProtobufIdempotencyLevel;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufRpcIdempotencyChangeResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_IDEMPOTENCY_CHANGE_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufIdempotencyLoss[];
}

const levels = new Set<ProtobufIdempotencyLevel>([
  'IDEMPOTENCY_UNKNOWN',
  'IDEMPOTENT',
  'NO_SIDE_EFFECTS',
]);
const rank: Record<ProtobufIdempotencyLevel, number> = {
  IDEMPOTENCY_UNKNOWN: 0,
  IDEMPOTENT: 1,
  NO_SIDE_EFFECTS: 2,
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalize(
  inventory: ProtobufIdempotencyInventory,
  rpcInventory: ProtobufServiceInventory,
): Map<string, ProtobufIdempotencyMethod> {
  if (
    !isRecord(inventory) ||
    inventory.status !== rpcInventory.status ||
    !Array.isArray(inventory.methods) ||
    inventory.methods.length > 10000
  ) {
    return invalid();
  }
  const rpcMethods = new Set(
    rpcInventory.services.flatMap((service) =>
      service.methods.map((method) => `${service.fullName}/${method.name}`),
    ),
  );
  const methods = new Map<string, ProtobufIdempotencyMethod>();
  for (let index = 0; index < inventory.methods.length; index++) {
    if (!(index in inventory.methods)) return invalid();
    const method: unknown = inventory.methods[index];
    if (!isRecord(method)) return invalid();
    const { fullName, methodName, idempotencyLevel, source } = method;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      typeof methodName !== 'string' ||
      (idempotencyLevel !== undefined &&
        !levels.has(idempotencyLevel as ProtobufIdempotencyLevel)) ||
      (source !== undefined &&
        (!isRecord(source) ||
          typeof source.file !== 'string' ||
          source.file.length === 0 ||
          source.file.length > 512 ||
          !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/.test(source.file) ||
          typeof source.line !== 'number' ||
          !Number.isSafeInteger(source.line) ||
          source.line < 1))
    ) {
      return invalid();
    }
    const identity = `${fullName}/${methodName}`;
    if (!rpcMethods.has(identity) || methods.has(identity)) return invalid();
    methods.set(identity, method as unknown as ProtobufIdempotencyMethod);
  }
  return methods;
}

/** Compares caller-normalized explicit method options; it does not infer server behavior. */
export function diffProtobufRpcIdempotencyChanges(input: {
  readonly before: ProtobufServiceInventory & {
    readonly idempotency: ProtobufIdempotencyInventory;
  };
  readonly after: ProtobufServiceInventory & { readonly idempotency: ProtobufIdempotencyInventory };
}): ProtobufRpcIdempotencyChangeResult {
  if (!isRecord(input) || !isRecord(input.before) || !isRecord(input.after)) return invalid();
  // Reuse the RPC identity and bounded inventory validation.
  diffProtobufRpcs({ before: input.before, after: input.after });
  const before = normalize(input.before.idempotency, input.before);
  const after = normalize(input.after.idempotency, input.after);
  const diagnostics: ProtobufIdempotencyLoss[] = [];

  for (const identity of [...before.keys()].sort(compare)) {
    const oldMethod = before.get(identity)!;
    if (oldMethod.idempotencyLevel === undefined || rank[oldMethod.idempotencyLevel] === 0)
      continue;
    const beforeLevel = oldMethod.idempotencyLevel as 'NO_SIDE_EFFECTS' | 'IDEMPOTENT';
    const newMethod = after.get(identity);
    const rpcMethodStillPresent = input.after.services.some(
      (service) =>
        service.fullName === oldMethod.fullName &&
        service.methods.some((method) => method.name === oldMethod.methodName),
    );
    const matchingService = input.after.services.find(
      (service) => service.fullName === oldMethod.fullName,
    );
    if (
      !newMethod &&
      (!rpcMethodStillPresent ||
        input.after.status !== 'complete' ||
        matchingService?.incomplete === true)
    )
      continue;
    const afterLevel = newMethod?.idempotencyLevel ?? 'IDEMPOTENCY_UNKNOWN';
    if (rank[afterLevel] < rank[beforeLevel]) {
      diagnostics.push({
        code: 'idempotency-guarantee-lost',
        fullName: oldMethod.fullName,
        methodName: oldMethod.methodName,
        beforeLevel,
        afterLevel,
        ...(oldMethod.source ? { beforeSource: oldMethod.source } : {}),
        ...(newMethod?.source ? { afterSource: newMethod.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_RPC_IDEMPOTENCY_CHANGE_VERSION,
    status:
      input.before.status === 'complete' &&
      input.after.status === 'complete' &&
      !input.before.services.some((service) => service.incomplete) &&
      !input.after.services.some((service) => service.incomplete)
        ? 'compared'
        : 'inconclusive',
    diagnostics,
  };
}
