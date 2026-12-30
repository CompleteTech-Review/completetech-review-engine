import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';

/** Comparison of caller-normalized protobuf message inventories; no files or tools are run. */
export const PROTOBUF_MESSAGE_REMOVALS_VERSION = '1.0.0';

export interface ProtobufMessageRemoval {
  readonly code: 'removed-message';
  readonly fullName: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufMessageRemovalNotice = {
  readonly code: 'inventory-incomplete' | 'inventory-unknown';
  readonly side: 'before' | 'after';
  readonly evidenceLevel: 'static_tool';
};

export interface ProtobufMessageRemovalsResult {
  readonly validatorVersion: typeof PROTOBUF_MESSAGE_REMOVALS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly (ProtobufMessageRemoval | ProtobufMessageRemovalNotice)[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufMessageRemovals(input: {
  readonly before: ProtobufInventory;
  readonly after: ProtobufInventory;
}): ProtobufMessageRemovalsResult {
  // The field comparator owns the normalized message, field, and source validation limits.
  diffProtobufFields(input);

  const diagnostics: (ProtobufMessageRemoval | ProtobufMessageRemovalNotice)[] = [];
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
    const retained = new Set(input.after.messages.map((message) => message.fullName));
    const removed = input.before.messages
      .filter((message) => !retained.has(message.fullName))
      .slice()
      .sort((a, b) => compareText(a.fullName, b.fullName));
    for (const message of removed) {
      diagnostics.push({
        code: 'removed-message',
        fullName: message.fullName,
        ...(message.source ? { beforeSource: message.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: PROTOBUF_MESSAGE_REMOVALS_VERSION,
    status:
      input.before.status === 'complete' && input.after.status === 'complete'
        ? 'compared'
        : 'inconclusive',
    diagnostics,
  };
}
