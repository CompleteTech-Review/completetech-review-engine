import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  deriveIdempotencyKey,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';
import {
  decideStageRetry,
  type StageFailure,
  type StageRetryInput,
} from '../src/stage-retry-policy.js';

const pin = { workflowKey: 'provider-outage', workflowVersion: 7, stageId: 'review' };
const binding = { tenantId: 'tenant', runId: 'run', headSha: 'b'.repeat(40) };
const model = { provider: 'synthetic', model: 'test-model', modelRevision: 'v1' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: pin.workflowKey,
  version: pin.workflowVersion,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: pin.stageId,
      type: 'model_turn',
      dependsOn: ['start'],
      config: {
        ...model,
        context: 'fresh',
        timeoutMs: 1000,
        maxOutputTokens: 20,
        maxCostMicrousd: 50,
      },
    },
    { id: 'finish', type: 'finish', dependsOn: [pin.stageId], config: {} },
  ],
});
const digest = 'c'.repeat(64);
const startLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
});
const stageInput = (attempts: number, failure: StageFailure, nowMs: number): StageRetryInput => ({
  pin,
  checkpoint: { pin: { ...pin }, attempts, failure },
  maxAttempts: 4,
  deadlineMs: 1000,
  nowMs,
});

function stableKey(kind: 'review' | 'debit') {
  return deriveIdempotencyKey({
    tenantId: binding.tenantId,
    runId: binding.runId,
    deliveryId: `${pin.workflowKey}:${pin.workflowVersion}:${pin.stageId}:${kind}`,
    sourceSha: binding.headSha,
  });
}

function dispatcher(execute: SyntheticTurnExecutor) {
  return createModelNodeDispatcher({
    binding,
    base: {
      formatVersion: 1,
      encodedContext,
      byteLength: Buffer.byteLength(encodedContext),
      contextHash: createHash('sha256').update(encodedContext).digest('hex'),
    },
    budgetBytes: 1000,
    deadline: Date.now() + 10_000,
    execute,
    maxStoreBytes: 10_000,
    initial: [{ binding, nodeId: 'start', content: 'synthetic context' }],
  });
}

async function invoke(execute: SyntheticTurnExecutor) {
  return dispatcher(execute).dispatch({
    document,
    contentDigest: digest,
    ledger: startLedger(),
    nodeId: pin.stageId,
    event: { type: 'pull_request', admitted: true },
    outputs: { start: { type: 'pull_request', admitted: true } },
    copyOutput: structuredClone,
  });
}

describe('provider outage replay', () => {
  it('recovers after a transient failure across a simulated restart with the same pin', async () => {
    let nowMs = 100;
    let attempts = 0;
    const reviewWrites = new Set<string>();
    const debitWrites = new Set<string>();
    const execute: SyntheticTurnExecutor = async (request) => {
      attempts += 1;
      if (attempts === 1) throw new Error('synthetic provider unavailable');
      reviewWrites.add(stableKey('review'));
      debitWrites.add(stableKey('debit'));
      return {
        binding: request.binding,
        nodeId: request.nodeId,
        model,
        output: 'synthetic recovered review',
        outputTokens: 1,
        costMicrousd: 1,
      };
    };

    const first = await invoke(execute);
    expect(first).toMatchObject({ kind: 'executed', outcome: 'handler_failed' });
    const checkpoint = {
      pin: { ...pin },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 25 } as const,
    };
    const persisted = structuredClone(checkpoint);
    nowMs += 25;
    expect(
      decideStageRetry({ pin, checkpoint: persisted, maxAttempts: 4, deadlineMs: 1000, nowMs }),
    ).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    const recovered = await invoke(execute);
    expect(recovered).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(reviewWrites).toEqual(new Set([stableKey('review')]));
    expect(debitWrites).toEqual(new Set([stableKey('debit')]));
    expect(attempts).toBe(2);
  });

  it('keeps repeated throttling incomplete after the deadline', () => {
    let checkpoint = {
      pin: { ...pin },
      attempts: 1,
      failure: { kind: 'rate_limited', retryDelayMs: 400 } as const,
    };
    let nowMs = 100;
    let decision = decideStageRetry({ pin, checkpoint, maxAttempts: 5, deadlineMs: 1000, nowMs });
    expect(decision.kind).toBe('retry');
    checkpoint = { ...checkpoint, attempts: 2 };
    nowMs = 500;
    decision = decideStageRetry({
      ...stageInput(2, { kind: 'rate_limited', retryDelayMs: 400 }, nowMs),
      checkpoint,
    });
    expect(decision.kind).toBe('retry');
    checkpoint = { ...checkpoint, attempts: 3 };
    nowMs = 900;
    decision = decideStageRetry({
      ...stageInput(3, { kind: 'rate_limited', retryDelayMs: 100 }, nowMs),
      checkpoint,
    });
    expect(decision).toEqual({ kind: 'exhausted', reason: 'deadline' });
  });

  it('stops at the attempt limit without dispatching another attempt', async () => {
    let calls = 0;
    const decision = decideStageRetry(stageInput(4, { kind: 'transient', retryDelayMs: 0 }, 500));
    if (decision.kind === 'retry')
      await invoke(async () => {
        calls += 1;
        throw new Error('unexpected');
      });
    expect(decision).toEqual({ kind: 'exhausted', reason: 'attempts' });
    expect(calls).toBe(0);
  });

  it('does not replay an uncertain side effect or represent it as a successful review', async () => {
    let reviewWrites = 0;
    let debitWrites = 0;
    let calls = 0;
    const execute: SyntheticTurnExecutor = async () => {
      calls += 1;
      reviewWrites += 1;
      debitWrites += 1;
      throw new Error('synthetic response lost after local effects');
    };
    const result = await invoke(execute);
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { status: 'failed' },
    });
    const decision = decideStageRetry(stageInput(1, { kind: 'unknown_side_effect' }, 100));
    if (decision.kind === 'retry') await invoke(execute);
    expect(decision).toEqual({ kind: 'unknown_side_effect' });
    expect(calls).toBe(1);
    expect(reviewWrites).toBe(1);
    expect(debitWrites).toBe(1);
    expect(result).not.toMatchObject({ outcome: 'succeeded' });
  });
});
