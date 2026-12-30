import { createHash } from 'node:crypto';
import type { SyntheticTurnExecutor, SyntheticTurnRequest } from './workflow-model-step.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** Maximum encoded context size accepted by the derived context lineage writer (4 MiB). */
export const MAX_TURN_LINEAGE_BYTES = 4 * 1024 * 1024;

export interface TurnLineageRecordRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly parentId: string;
  readonly id: string;
  readonly encodedBytes: Uint8Array;
}

export interface TurnLineageReceipt {
  readonly id: string;
  readonly contentHash: string;
}

/** Structural contract matching the internal derived context lineage writer in @ctr/db. */
export interface TurnLineageWriter {
  write(request: TurnLineageRecordRequest, signal?: AbortSignal): Promise<TurnLineageReceipt>;
}

export interface TurnLineageIdentity {
  readonly parentId: string;
  readonly id: string;
}

export interface TurnLineageRecorderOptions {
  readonly writer: TurnLineageWriter;
  readonly lineage: TurnLineageIdentity;
  readonly execute: SyntheticTurnExecutor;
}

/**
 * Internal only: wraps a SyntheticTurnExecutor passed to executeWorkflowModelStep
 * so the exact UTF-8 context bytes are recorded with the caller's pinned parent and
 * child snapshot identities and the returned receipt is verified before execution.
 *
 * The review package stays independent of database internals; the caller supplies
 * an authorized writer matching the derived context lineage contract.
 */
export function withTurnLineageBeforeExecution(
  options: TurnLineageRecorderOptions,
): SyntheticTurnExecutor {
  if (
    !options ||
    !options.writer ||
    typeof options.writer.write !== 'function' ||
    typeof options.execute !== 'function' ||
    !options.lineage ||
    typeof options.lineage.parentId !== 'string' ||
    typeof options.lineage.id !== 'string' ||
    !UUID.test(options.lineage.parentId) ||
    !UUID.test(options.lineage.id) ||
    options.lineage.id === options.lineage.parentId
  ) {
    throw new Error('invalid_lineage');
  }

  const writer = options.writer;
  const execute = options.execute;
  const parentId = options.lineage.parentId;
  const id = options.lineage.id;

  return async function recordedSyntheticTurnExecutor(
    request: SyntheticTurnRequest,
  ): Promise<unknown> {
    const { binding, nodeId, model, context, maxOutputTokens, maxCostMicrousd, deadline, signal } =
      request;
    if (signal.aborted) throw new Error('cancelled');
    if (Date.now() >= deadline) throw new Error('deadline_exceeded');

    if (
      !binding ||
      !UUID.test(binding.tenantId) ||
      !UUID.test(binding.runId) ||
      !SHA.test(binding.headSha)
    ) {
      throw new Error('invalid_lineage');
    }

    const encodedContext = context.encodedContext;
    if (typeof encodedContext !== 'string') throw new Error('invalid_lineage');
    const encodedBytes = Buffer.from(encodedContext, 'utf8');
    if (encodedBytes.byteLength !== context.byteLength) throw new Error('invalid_lineage');
    if (encodedBytes.byteLength < 1 || encodedBytes.byteLength > MAX_TURN_LINEAGE_BYTES) {
      throw new Error('context_too_large');
    }

    const expectedHash = createHash('sha256').update(encodedBytes).digest('hex');
    const recordRequest: TurnLineageRecordRequest = {
      tenantId: binding.tenantId,
      runId: binding.runId,
      headSha: binding.headSha,
      parentId,
      id,
      encodedBytes: Uint8Array.from(encodedBytes),
    };

    const receipt = await writer.write(recordRequest, signal);
    if (signal.aborted) throw new Error('cancelled');
    if (Date.now() >= deadline) throw new Error('deadline_exceeded');

    if (
      !receipt ||
      typeof receipt !== 'object' ||
      receipt.id !== id ||
      typeof receipt.contentHash !== 'string' ||
      !DIGEST.test(receipt.contentHash) ||
      receipt.contentHash !== expectedHash
    ) {
      throw new Error('lineage_mismatch');
    }

    const pinnedRequest: SyntheticTurnRequest = Object.freeze({
      binding: Object.freeze({
        tenantId: binding.tenantId,
        runId: binding.runId,
        headSha: binding.headSha,
      }),
      nodeId,
      model: Object.freeze({
        provider: model.provider,
        model: model.model,
        modelRevision: model.modelRevision,
      }),
      context: Object.freeze({
        encodedContext,
        byteLength: encodedBytes.byteLength,
      }),
      maxOutputTokens,
      maxCostMicrousd,
      deadline,
      signal,
    });

    return execute(pinnedRequest);
  };
}
