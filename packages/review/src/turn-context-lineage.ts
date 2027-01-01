import { createHash } from 'node:crypto';
import type { SyntheticTurnExecutor, SyntheticTurnRequest } from './workflow-model-step.js';

export const MAX_TURN_LINEAGE_BYTES = 4 * 1024 * 1024;

export interface TurnContextLineageKey {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly id: string;
}

export interface TurnContextLineageWriteRequest extends TurnContextLineageKey {
  readonly encodedBytes: Uint8Array;
}

export interface TurnContextLineageReadRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly id: string;
  readonly expectedParentId: string;
  readonly encodedBytes: Uint8Array;
}

export interface TurnContextLineageWriter {
  write(
    request: TurnContextLineageWriteRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly id: string; readonly contentHash: string }>;
}

export interface TurnContextLineageReadback {
  readonly id: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly contentHash: string;
}

export interface TurnContextLineageReader {
  read(
    request: TurnContextLineageReadRequest,
    signal?: AbortSignal,
  ): Promise<TurnContextLineageReadback>;
}

export interface TurnContextLineagePorts {
  readonly key: TurnContextLineageKey;
  readonly writer: TurnContextLineageWriter;
  readonly reader: TurnContextLineageReader;
}

/** Decorates a synthetic executor with durable lineage write and readback verification. */
export function withTurnContextLineage(
  execute: SyntheticTurnExecutor,
  ports: TurnContextLineagePorts,
): SyntheticTurnExecutor {
  return async (request: SyntheticTurnRequest) => {
    const { key, writer, reader } = ports;
    const bytes = new TextEncoder().encode(request.context.encodedContext);
    const unavailable = () => new Error('Turn context lineage unavailable');
    try {
      if (
        bytes.byteLength < 1 ||
        bytes.byteLength > MAX_TURN_LINEAGE_BYTES ||
        key.tenantId !== request.binding.tenantId ||
        key.runId !== request.binding.runId ||
        key.headSha !== request.binding.headSha ||
        !key.id ||
        !key.parentId ||
        key.id === key.parentId
      )
        throw unavailable();
      request.signal.throwIfAborted();
      const contentHash = createHash('sha256').update(bytes).digest('hex');
      const stored = await writer.write({ ...key, encodedBytes: bytes.slice() }, request.signal);
      request.signal.throwIfAborted();
      if (stored.id !== key.id || stored.contentHash !== contentHash) throw unavailable();
      const checked = await reader.read(
        {
          tenantId: key.tenantId,
          runId: key.runId,
          headSha: key.headSha,
          id: key.id,
          expectedParentId: key.parentId,
          encodedBytes: bytes.slice(),
        },
        request.signal,
      );
      request.signal.throwIfAborted();
      if (
        checked.id !== key.id ||
        checked.tenantId !== key.tenantId ||
        checked.runId !== key.runId ||
        checked.headSha !== key.headSha ||
        checked.parentId !== key.parentId ||
        checked.contentHash !== contentHash
      )
        throw unavailable();
    } catch {
      if (request.signal.aborted) throw new Error('cancelled');
      throw unavailable();
    }
    return execute(request);
  };
}
