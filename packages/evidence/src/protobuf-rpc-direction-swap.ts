import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufMessage,
} from './protobuf-field-delta.js';
import {
  diffProtobufRpcs,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export type { ProtobufInventory, ProtobufServiceInventory, ProtobufSourceRef };

/** Detection of retained protobuf RPCs whose distinct request and response message types swap. */
export const PROTOBUF_RPC_DIRECTION_SWAP_VERSION = '1.0.0';

export type ProtobufRpcDirection = 'request' | 'response';

export interface ProtobufRpcDirectionComparison {
  readonly direction: ProtobufRpcDirection;
  readonly beforeMessageType: string;
  readonly afterMessageType: string;
  readonly comparisonStatus: 'verified' | 'inconclusive';
  readonly conflictingFieldNumbers: readonly number[];
}

export interface ProtobufRpcDirectionSwap {
  readonly fullName: string;
  readonly methodName: string;
  readonly beforeRequestType: string;
  readonly afterRequestType: string;
  readonly beforeResponseType: string;
  readonly afterResponseType: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly wireIncompatible: false;
  readonly directions: {
    readonly request: ProtobufRpcDirectionComparison;
    readonly response: ProtobufRpcDirectionComparison;
  };
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufRpcDirectionSwapDiagnostic =
  | {
      readonly code: 'direction-swap';
      readonly fullName: string;
      readonly methodName: string;
      readonly beforeRequestType: string;
      readonly afterRequestType: string;
      readonly beforeResponseType: string;
      readonly afterResponseType: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly wireIncompatible: false;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-field-type';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: ProtobufRpcDirection;
      readonly beforeMessageType: string;
      readonly afterMessageType: string;
      readonly fieldNumber: number;
      readonly beforeName: string;
      readonly afterName: string;
      readonly beforeType: string;
      readonly afterType: string;
      readonly beforeMethodSource?: ProtobufSourceRef;
      readonly afterMethodSource?: ProtobufSourceRef;
      readonly beforeFieldSource?: ProtobufSourceRef;
      readonly afterFieldSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly inventoryKind: 'rpc' | 'message';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'message-missing';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: ProtobufRpcDirection;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: ProtobufRpcDirection;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcDirectionSwapResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_DIRECTION_SWAP_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly swaps: readonly ProtobufRpcDirectionSwap[];
  readonly diagnostics: readonly ProtobufRpcDirectionSwapDiagnostic[];
}

const MAX_DIAGNOSTICS = 10_000;
const COMPARISON_MESSAGE_NAME = 'direction_compare';

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function pushDiagnostic(
  output: ProtobufRpcDirectionSwapDiagnostic[],
  diagnostic: ProtobufRpcDirectionSwapDiagnostic,
): void {
  if (output.length >= MAX_DIAGNOSTICS) {
    throw new Error('protobuf RPC direction swap diagnostic limit exceeded');
  }
  output.push(diagnostic);
}

interface TypeChange {
  readonly fullName: string;
  readonly methodName: string;
  readonly beforeType: string;
  readonly afterType: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
}

/**
 * Compares caller-normalized protobuf RPC and message inventories to detect retained
 * methods whose distinct request and response message types exchanged places.
 * Makes no wire-incompatibility claim from a type-name swap alone.
 */
export function detectProtobufRpcDirectionSwaps(input: {
  readonly beforeRpcs: ProtobufServiceInventory;
  readonly afterRpcs: ProtobufServiceInventory;
  readonly beforeMessages: ProtobufInventory;
  readonly afterMessages: ProtobufInventory;
}): ProtobufRpcDirectionSwapResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid normalized input');
  }

  const rpcResult = diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const messageValidation = diffProtobufFields({
    before: input.beforeMessages,
    after: input.afterMessages,
  });

  const diagnostics: ProtobufRpcDirectionSwapDiagnostic[] = [];
  const swaps: ProtobufRpcDirectionSwap[] = [];
  let inconclusive =
    rpcResult.status === 'inconclusive' || messageValidation.status === 'inconclusive';

  for (const diag of rpcResult.diagnostics) {
    if (diag.code === 'inventory-incomplete' || diag.code === 'inventory-unknown') {
      pushDiagnostic(diagnostics, {
        code: diag.code,
        inventoryKind: 'rpc',
        side: diag.side,
        evidenceLevel: 'static_tool',
      });
    } else if (diag.code === 'incomplete-service') {
      pushDiagnostic(diagnostics, {
        code: 'incomplete-service',
        fullName: diag.fullName,
        side: diag.side,
        ...(diag.source ? { source: diag.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }

  for (const [side, inventory] of [
    ['before', input.beforeMessages],
    ['after', input.afterMessages],
  ] as const) {
    if (inventory.status === 'complete') continue;
    inconclusive = true;
    pushDiagnostic(diagnostics, {
      code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      inventoryKind: 'message',
      side,
      evidenceLevel: 'static_tool',
    });
  }

  const requestChanges = new Map<string, TypeChange>();
  const responseChanges = new Map<string, TypeChange>();

  for (const diag of rpcResult.diagnostics) {
    const key =
      diag.code === 'changed-request-type' || diag.code === 'changed-response-type'
        ? `${diag.fullName}\0${diag.methodName}`
        : undefined;
    if (!key) continue;
    if (diag.code === 'changed-request-type') {
      requestChanges.set(key, diag);
    } else if (diag.code === 'changed-response-type') {
      responseChanges.set(key, diag);
    }
  }

  const candidateKeys = [...requestChanges.keys()]
    .filter((key) => responseChanges.has(key))
    .map((key) => {
      const req = requestChanges.get(key)!;
      const res = responseChanges.get(key)!;
      return { key, req, res };
    })
    .filter(
      ({ req, res }) =>
        req.beforeType !== res.beforeType &&
        req.beforeType === res.afterType &&
        req.afterType === res.beforeType,
    )
    .sort(
      (a, b) =>
        compare(a.req.fullName, b.req.fullName) || compare(a.req.methodName, b.req.methodName),
    );

  const beforeMessageMap = new Map<string, ProtobufMessage>(
    input.beforeMessages.messages.map((message) => [message.fullName, message]),
  );
  const afterMessageMap = new Map<string, ProtobufMessage>(
    input.afterMessages.messages.map((message) => [message.fullName, message]),
  );

  const pairDeltaCache = new Map<string, ReturnType<typeof diffProtobufFields>>();
  const inventoriesComplete =
    input.beforeMessages.status === 'complete' && input.afterMessages.status === 'complete';

  for (const { req, res } of candidateKeys) {
    const { fullName, methodName } = req;
    const methodSources = {
      ...(req.beforeSource ? { beforeSource: req.beforeSource } : {}),
      ...(req.afterSource ? { afterSource: req.afterSource } : {}),
    };
    const conflictMethodSources = {
      ...(req.beforeSource ? { beforeMethodSource: req.beforeSource } : {}),
      ...(req.afterSource ? { afterMethodSource: req.afterSource } : {}),
    };

    pushDiagnostic(diagnostics, {
      code: 'direction-swap',
      fullName,
      methodName,
      beforeRequestType: req.beforeType,
      afterRequestType: req.afterType,
      beforeResponseType: res.beforeType,
      afterResponseType: res.afterType,
      ...methodSources,
      wireIncompatible: false,
      evidenceLevel: 'static_tool',
    });

    const compareDirection = (
      direction: ProtobufRpcDirection,
      beforeMessageType: string,
      afterMessageType: string,
    ): ProtobufRpcDirectionComparison => {
      const beforeMessage = beforeMessageMap.get(beforeMessageType);
      const afterMessage = afterMessageMap.get(afterMessageType);
      const conflictingFieldNumbers: number[] = [];

      if (!beforeMessage || !afterMessage) {
        inconclusive = true;
        if (!beforeMessage) {
          pushDiagnostic(diagnostics, {
            code: 'message-missing',
            fullName,
            methodName,
            direction,
            messageType: beforeMessageType,
            side: 'before',
            evidenceLevel: 'static_tool',
          });
        }
        if (!afterMessage) {
          pushDiagnostic(diagnostics, {
            code: 'message-missing',
            fullName,
            methodName,
            direction,
            messageType: afterMessageType,
            side: 'after',
            evidenceLevel: 'static_tool',
          });
        }
        return {
          direction,
          beforeMessageType,
          afterMessageType,
          comparisonStatus: 'inconclusive',
          conflictingFieldNumbers,
        };
      }

      const cacheKey = `${beforeMessageType}\0${afterMessageType}`;
      let delta = pairDeltaCache.get(cacheKey);
      if (!delta) {
        delta = diffProtobufFields({
          before: {
            status: input.beforeMessages.status,
            messages: [{ ...beforeMessage, fullName: COMPARISON_MESSAGE_NAME }],
          },
          after: {
            status: input.afterMessages.status,
            messages: [{ ...afterMessage, fullName: COMPARISON_MESSAGE_NAME }],
          },
        });
        pairDeltaCache.set(cacheKey, delta);
      }

      const directionComplete =
        inventoriesComplete && !beforeMessage.incomplete && !afterMessage.incomplete;
      if (!directionComplete) {
        inconclusive = true;
      }

      for (const item of delta.diagnostics) {
        if (item.code === 'incomplete-message') {
          pushDiagnostic(diagnostics, {
            code: 'incomplete-message',
            fullName,
            methodName,
            direction,
            messageType: item.side === 'before' ? beforeMessageType : afterMessageType,
            side: item.side,
            ...(item.source ? { source: item.source } : {}),
            evidenceLevel: 'static_tool',
          });
        } else if (item.code === 'changed-field-type') {
          conflictingFieldNumbers.push(item.fieldNumber);
          pushDiagnostic(diagnostics, {
            code: 'changed-field-type',
            fullName,
            methodName,
            direction,
            beforeMessageType,
            afterMessageType,
            fieldNumber: item.fieldNumber,
            beforeName: item.beforeName,
            afterName: item.afterName,
            beforeType: item.beforeType,
            afterType: item.afterType,
            ...conflictMethodSources,
            ...(item.beforeSource ? { beforeFieldSource: item.beforeSource } : {}),
            ...(item.afterSource ? { afterFieldSource: item.afterSource } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }

      return {
        direction,
        beforeMessageType,
        afterMessageType,
        comparisonStatus: directionComplete ? 'verified' : 'inconclusive',
        conflictingFieldNumbers,
      };
    };

    const requestComparison = compareDirection('request', req.beforeType, req.afterType);
    const responseComparison = compareDirection('response', res.beforeType, res.afterType);

    swaps.push({
      fullName,
      methodName,
      beforeRequestType: req.beforeType,
      afterRequestType: req.afterType,
      beforeResponseType: res.beforeType,
      afterResponseType: res.afterType,
      ...methodSources,
      wireIncompatible: false,
      directions: {
        request: requestComparison,
        response: responseComparison,
      },
      evidenceLevel: 'static_tool',
    });
  }

  return {
    validatorVersion: PROTOBUF_RPC_DIRECTION_SWAP_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    swaps,
    diagnostics,
  };
}
