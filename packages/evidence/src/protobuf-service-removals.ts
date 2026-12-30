import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export type { ProtobufRpcMethod, ProtobufService, ProtobufServiceInventory, ProtobufSourceRef };

/** Comparison of caller-normalized protobuf service inventories; no files or tools are run. */
export const PROTOBUF_SERVICE_REMOVALS_VERSION = '1.0.0';

export type ProtobufServiceRemovalDiagnostic =
  | {
      readonly code: 'removed-service';
      readonly fullName: string;
      readonly methodCount: number | null;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufServiceRemovalsResult {
  readonly validatorVersion: typeof PROTOBUF_SERVICE_REMOVALS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufServiceRemovalDiagnostic[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufServiceRemovals(input: {
  readonly before: ProtobufServiceInventory;
  readonly after: ProtobufServiceInventory;
}): ProtobufServiceRemovalsResult {
  // Reuse the RPC comparator's bounded normalized-input validation without emitting method deltas.
  diffProtobufRpcs(input);

  const diagnostics: ProtobufServiceRemovalDiagnostic[] = [];
  if (input.before.status !== 'complete') {
    diagnostics.push({
      code: input.before.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  }
  if (input.after.status !== 'complete') {
    diagnostics.push({
      code: input.after.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  }

  if (input.after.status === 'complete') {
    const retained = new Set(input.after.services.map((service) => service.fullName));
    const removed = input.before.services
      .filter((service) => !retained.has(service.fullName))
      .slice()
      .sort((a, b) => compareText(a.fullName, b.fullName));
    for (const service of removed) {
      diagnostics.push({
        code: 'removed-service',
        fullName: service.fullName,
        methodCount: service.incomplete ? null : service.methods.length,
        ...(service.source ? { beforeSource: service.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: PROTOBUF_SERVICE_REMOVALS_VERSION,
    status:
      input.before.status === 'complete' && input.after.status === 'complete'
        ? 'compared'
        : 'inconclusive',
    diagnostics,
  };
}
