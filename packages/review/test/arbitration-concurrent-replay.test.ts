import { describe, expect, it } from 'vitest';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';
import { verifyArbitrationBatchReplay } from '../src/arbitration-batch-replay.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const TENANT_ID = 'tenant-1';
const RUN_ID = 'run-1';

const roster = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const node = {
  id: 'join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function scopeKey(scope: { tenantId: string; runId: string; headSha: string }): string {
  return JSON.stringify([scope.tenantId, scope.runId, scope.headSha]);
}

interface AttemptOptions {
  readonly id: string;
  readonly arrived?: Deferred;
  readonly beforeCommit?: Promise<void>;
  readonly committed?: Deferred;
  readonly beforeAck?: Promise<void>;
  readonly failAck?: Error;
}

interface AttemptLog {
  readonly id: string;
  readonly scopeKey: string;
  readonly outcome: 'recorded' | 'replayed' | 'conflict';
  readonly acked: boolean;
}

/** Deterministic in-memory recorder serializing commits per (tenant, run, head) scope. */
function createBarrierRecorder() {
  const retained = new Map<string, { canonical: string; records: ArbitrationRecord[] }>();
  const scopeChains = new Map<string, Promise<void>>();
  const commitCounts = new Map<string, number>();
  const activeCommits = new Map<string, number>();
  const maxConcurrentCommits = new Map<string, number>();
  const attempts: AttemptLog[] = [];

  let activeCalls = 0;
  let maxConcurrentCalls = 0;
  let totalCalls = 0;

  async function record(
    records: readonly ArbitrationRecord[],
    options: AttemptOptions = { id: `call-${totalCalls + 1}` },
  ): Promise<'recorded' | 'replayed' | 'conflict'> {
    const first = records[0];
    if (!first) {
      throw new Error('Recorder received empty batch');
    }
    const key = scopeKey(first);
    totalCalls += 1;
    activeCalls += 1;
    maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);

    try {
      options.arrived?.resolve();
      if (options.beforeCommit) {
        await options.beforeCommit;
      }

      const previous = scopeChains.get(key) ?? Promise.resolve();
      let releaseScope!: () => void;
      const current = new Promise<void>((resolve) => {
        releaseScope = resolve;
      });
      scopeChains.set(
        key,
        previous.then(() => current),
      );

      await previous;
      let outcome: 'recorded' | 'replayed' | 'conflict';
      try {
        const inFlight = (activeCommits.get(key) ?? 0) + 1;
        activeCommits.set(key, inFlight);
        maxConcurrentCommits.set(key, Math.max(maxConcurrentCommits.get(key) ?? 0, inFlight));

        const incomingCanonical = canonicalJson(records);
        const existing = retained.get(key);
        if (!existing) {
          retained.set(key, {
            canonical: incomingCanonical,
            records: structuredClone([...records]),
          });
          commitCounts.set(key, (commitCounts.get(key) ?? 0) + 1);
          outcome = 'recorded';
        } else {
          outcome = existing.canonical === incomingCanonical ? 'replayed' : 'conflict';
        }
        activeCommits.set(key, inFlight - 1);
      } finally {
        releaseScope();
      }

      options.committed?.resolve();
      if (options.beforeAck) {
        await options.beforeAck;
      }
      if (options.failAck) {
        attempts.push({ id: options.id, scopeKey: key, outcome, acked: false });
        throw options.failAck;
      }

      attempts.push({ id: options.id, scopeKey: key, outcome, acked: true });
      return outcome;
    } finally {
      activeCalls -= 1;
    }
  }

  return {
    record,
    retainedFor(scope: { tenantId: string; runId: string; headSha: string }) {
      const entry = retained.get(scopeKey(scope));
      return entry ? structuredClone(entry.records) : undefined;
    },
    commitCountFor(scope: { tenantId: string; runId: string; headSha: string }) {
      return commitCounts.get(scopeKey(scope)) ?? 0;
    },
    maxConcurrentCommitsFor(scope: { tenantId: string; runId: string; headSha: string }) {
      return maxConcurrentCommits.get(scopeKey(scope)) ?? 0;
    },
    get totalCalls() {
      return totalCalls;
    },
    get maxConcurrentCalls() {
      return maxConcurrentCalls;
    },
    get attempts(): readonly AttemptLog[] {
      return attempts;
    },
  };
}

function makeFindingEntry(
  headSha: string,
  id: string,
  choices: readonly ('agree' | 'disagree')[],
  options: {
    severity?: 'blocker' | 'medium';
    verifier?: {
      verdict?: 'confirmed' | 'refuted' | 'inconclusive';
      evidenceLevel?: 'test_reproduced' | 'static_tool';
      evidenceRef?: string;
    };
  } = {},
) {
  const scope = { tenantId: TENANT_ID, runId: RUN_ID, headSha };
  const verifier = options.verifier
    ? {
        findingId: id,
        headSha,
        agentId: 'verifier',
        vendor: 'other',
        tier: 'verifier',
        verdict: options.verifier.verdict ?? 'confirmed',
        evidenceLevel: options.verifier.evidenceLevel ?? 'test_reproduced',
        evidenceRef: options.verifier.evidenceRef ?? `verifier:${id}`,
      }
    : undefined;
  return {
    consensus: {
      node: { ...node, dependsOn: [...node.dependsOn] },
      roster: roster.map((member) => ({ ...member })),
      finding: {
        id,
        fingerprint: `fp-${id}`,
        agentId: 'producer',
        title: `Finding ${id}`,
        body: `Private evidence body for ${id}`,
        severity: options.severity ?? 'blocker',
        evidenceLevel: 'test_reproduced' as const,
        confidence: 0.9,
        file: 'example.ts',
        status: 'open' as const,
        headSha,
      },
      votes: choices.map((vote, index) => ({ ...roster[index]!, findingId: id, vote })),
    },
    producerVendor: 'primary',
    evidence: [
      { ...scope, findingId: id, ref: `finding:${id}` },
      ...(verifier ? [{ ...scope, findingId: id, ref: verifier.evidenceRef }] : []),
    ],
    ...(verifier ? { verifier } : {}),
  };
}

function baseBatch(headSha = HEAD_A): ArbitrationBatch {
  return {
    tenantId: TENANT_ID,
    runId: RUN_ID,
    headSha,
    findings: [
      makeFindingEntry(headSha, 'agreement', ['agree', 'agree', 'agree'], { severity: 'medium' }),
      makeFindingEntry(headSha, 'veto', ['disagree', 'disagree', 'agree'], {
        severity: 'blocker',
        verifier: { verdict: 'confirmed', evidenceLevel: 'test_reproduced' },
      }),
      makeFindingEntry(headSha, 'dissent', ['agree', 'agree', 'disagree'], { severity: 'medium' }),
    ],
  };
}

function reorderBatch(batch: ArbitrationBatch): ArbitrationBatch {
  return {
    ...batch,
    findings: [...batch.findings].reverse().map((entry) => ({
      ...entry,
      evidence: [...entry.evidence].reverse(),
      consensus: {
        ...entry.consensus,
        roster: [...entry.consensus.roster].reverse(),
        votes: [...entry.consensus.votes].reverse(),
        node: {
          ...entry.consensus.node,
          dependsOn: [...entry.consensus.node.dependsOn].reverse(),
        },
      },
    })),
  };
}

describe('arbitration recorder concurrent replay contract', () => {
  it('settles overlapping equivalent batches in different orders to one canonical batch', async () => {
    const recorder = createBarrierRecorder();
    const original = baseBatch(HEAD_A);
    const reordered = reorderBatch(original);

    const aArrived = deferred();
    const aGateCommit = deferred();
    const aCommitted = deferred();
    const aGateAck = deferred();

    const bArrived = deferred();
    const bGateCommit = deferred();
    const bCommitted = deferred();
    const bGateAck = deferred();

    const first = evaluateAndRecordArbitration(original, (records) =>
      recorder.record(records, {
        id: 'ordered',
        arrived: aArrived,
        beforeCommit: aGateCommit.promise,
        committed: aCommitted,
        beforeAck: aGateAck.promise,
      }),
    );
    const second = evaluateAndRecordArbitration(reordered, (records) =>
      recorder.record(records, {
        id: 'reordered',
        arrived: bArrived,
        beforeCommit: bGateCommit.promise,
        committed: bCommitted,
        beforeAck: bGateAck.promise,
      }),
    );

    await Promise.all([aArrived.promise, bArrived.promise]);
    aGateCommit.resolve();
    await aCommitted.promise;

    // Second attempt enters the commit path while the first has committed but not acked.
    bGateCommit.resolve();
    await bCommitted.promise;

    aGateAck.resolve();
    bGateAck.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(recorder.maxConcurrentCalls).toBe(2);
    expect(recorder.maxConcurrentCommitsFor(original)).toBe(1);
    expect(recorder.commitCountFor(original)).toBe(1);
    expect(recorder.attempts).toEqual([
      { id: 'ordered', scopeKey: scopeKey(original), outcome: 'recorded', acked: true },
      { id: 'reordered', scopeKey: scopeKey(original), outcome: 'replayed', acked: true },
    ]);

    expect(firstResult.status).toBe('complete');
    expect(secondResult).toEqual(firstResult);
    if (firstResult.status !== 'complete') throw new Error('expected complete');

    expect(
      firstResult.records.map((row) => [
        row.findingId,
        row.consensus.outcome,
        row.arbitration?.outcome,
      ]),
    ).toEqual([
      ['agreement', 'accepted', undefined],
      ['dissent', 'accepted', 'human_review'],
      ['veto', 'unresolved', 'veto'],
    ]);

    // Identical retry after both settle replays the same canonical batch.
    const retry = await evaluateAndRecordArbitration(reordered, (records) =>
      recorder.record(records, { id: 'retry' }),
    );
    expect(retry).toEqual(firstResult);
    expect(recorder.commitCountFor(original)).toBe(1);

    const retained = recorder.retainedFor(original)!;
    expect(await verifyArbitrationBatchReplay(original, retained)).toEqual({
      status: 'match',
      checkedRecords: 3,
      discrepancies: [],
      truncated: false,
    });
    expect(await verifyArbitrationBatchReplay(reordered, retained)).toEqual({
      status: 'match',
      checkedRecords: 3,
      discrepancies: [],
      truncated: false,
    });
  });

  it('rejects competing batches differing only in verifier evidence or a dissenting vote without leaking decisions', async () => {
    const recorder = createBarrierRecorder();
    const winner = baseBatch(HEAD_A);

    const verifierConflict = structuredClone(winner);
    verifierConflict.findings[1]!.verifier = {
      ...verifierConflict.findings[1]!.verifier!,
      verdict: 'inconclusive',
    };

    const voteConflict = structuredClone(winner);
    voteConflict.findings[0]!.consensus.votes[2]!.vote = 'disagree';

    const winnerArrived = deferred();
    const winnerCommitted = deferred();
    const winnerGateAck = deferred();

    const verifierArrived = deferred();
    const verifierGateCommit = deferred();
    const voteArrived = deferred();
    const voteGateCommit = deferred();

    const winnerPromise = evaluateAndRecordArbitration(winner, (records) =>
      recorder.record(records, {
        id: 'winner',
        arrived: winnerArrived,
        committed: winnerCommitted,
        beforeAck: winnerGateAck.promise,
      }),
    );
    await winnerCommitted.promise;

    const verifierPromise = evaluateAndRecordArbitration(verifierConflict, (records) =>
      recorder.record(records, {
        id: 'verifier-conflict',
        arrived: verifierArrived,
        beforeCommit: verifierGateCommit.promise,
      }),
    );
    const votePromise = evaluateAndRecordArbitration(voteConflict, (records) =>
      recorder.record(records, {
        id: 'vote-conflict',
        arrived: voteArrived,
        beforeCommit: voteGateCommit.promise,
      }),
    );

    await Promise.all([verifierArrived.promise, voteArrived.promise]);
    verifierGateCommit.resolve();
    voteGateCommit.resolve();
    winnerGateAck.resolve();

    const [winnerResult, verifierResult, voteResult] = await Promise.all([
      winnerPromise,
      verifierPromise,
      votePromise,
    ]);

    expect(recorder.commitCountFor(winner)).toBe(1);
    expect(winnerResult.status).toBe('complete');
    expect(verifierResult).toEqual({ status: 'incomplete', reason: 'conflict' });
    expect('records' in verifierResult).toBe(false);
    expect(voteResult).toEqual({ status: 'incomplete', reason: 'conflict' });
    expect('records' in voteResult).toBe(false);

    const retained = recorder.retainedFor(winner)!;
    expect(await verifyArbitrationBatchReplay(winner, retained)).toEqual({
      status: 'match',
      checkedRecords: 3,
      discrepancies: [],
      truncated: false,
    });
    expect(await verifyArbitrationBatchReplay(verifierConflict, retained)).toMatchObject({
      status: 'mismatch',
      discrepancies: [{ findingId: 'veto', kind: 'changed' }],
    });
    expect(await verifyArbitrationBatchReplay(voteConflict, retained)).toMatchObject({
      status: 'mismatch',
      discrepancies: [{ findingId: 'agreement', kind: 'changed' }],
    });

    const winnerRetry = await evaluateAndRecordArbitration(winner, (records) =>
      recorder.record(records, { id: 'winner-retry' }),
    );
    expect(winnerRetry).toEqual(winnerResult);
  });

  it('recovers from a lost acknowledgement via replay and validates retained records', async () => {
    const recorder = createBarrierRecorder();
    const original = baseBatch(HEAD_A);
    const reordered = reorderBatch(original);

    const committed = deferred();
    const releaseLostAck = deferred();

    const initialPromise = evaluateAndRecordArbitration(original, (records) =>
      recorder.record(records, {
        id: 'lost-ack',
        committed,
        beforeAck: releaseLostAck.promise,
        failAck: new Error('network reset after commit'),
      }),
    );

    await committed.promise;
    releaseLostAck.resolve();
    const initialResult = await initialPromise;

    expect(initialResult).toEqual({ status: 'incomplete', reason: 'recording_failed' });
    expect('records' in initialResult).toBe(false);
    expect(recorder.commitCountFor(original)).toBe(1);

    // A conflicting batch arriving after the lost ack must not replace the committed record.
    const competing = structuredClone(original);
    competing.findings[2]!.consensus.votes[1]!.vote = 'disagree';
    const competingResult = await evaluateAndRecordArbitration(competing, (records) =>
      recorder.record(records, { id: 'post-loss-conflict' }),
    );
    expect(competingResult).toEqual({ status: 'incomplete', reason: 'conflict' });
    expect('records' in competingResult).toBe(false);

    // Retrying with an equivalent reordered batch replays the already committed records.
    const retryResult = await evaluateAndRecordArbitration(reordered, (records) =>
      recorder.record(records, { id: 'retry-after-loss' }),
    );
    expect(retryResult.status).toBe('complete');
    if (retryResult.status !== 'complete') throw new Error('expected complete');
    expect(recorder.commitCountFor(original)).toBe(1);

    const retained = recorder.retainedFor(original)!;
    expect(retryResult.records).toEqual(retained);
    expect(await verifyArbitrationBatchReplay(original, retained)).toEqual({
      status: 'match',
      checkedRecords: 3,
      discrepancies: [],
      truncated: false,
    });
    expect(recorder.attempts).toEqual([
      { id: 'lost-ack', scopeKey: scopeKey(original), outcome: 'recorded', acked: false },
      { id: 'post-loss-conflict', scopeKey: scopeKey(original), outcome: 'conflict', acked: true },
      { id: 'retry-after-loss', scopeKey: scopeKey(original), outcome: 'replayed', acked: true },
    ]);
  });

  it('isolates unrelated heads during overlapping commits and conflicts', async () => {
    const recorder = createBarrierRecorder();
    const batchA = baseBatch(HEAD_A);
    const batchB: ArbitrationBatch = {
      tenantId: TENANT_ID,
      runId: RUN_ID,
      headSha: HEAD_B,
      findings: [
        makeFindingEntry(HEAD_B, 'agreement', ['agree', 'agree', 'agree'], { severity: 'medium' }),
        makeFindingEntry(HEAD_B, 'veto', ['agree', 'disagree', 'disagree'], {
          severity: 'blocker',
          verifier: { verdict: 'confirmed', evidenceLevel: 'test_reproduced' },
        }),
      ],
    };
    const conflictA = structuredClone(batchA);
    conflictA.findings[1]!.verifier = {
      ...conflictA.findings[1]!.verifier!,
      evidenceLevel: 'static_tool',
    };

    const aCommitted = deferred();
    const aGateAck = deferred();
    const bCommitted = deferred();
    const bGateAck = deferred();

    const promiseA = evaluateAndRecordArbitration(batchA, (records) =>
      recorder.record(records, {
        id: 'head-a',
        committed: aCommitted,
        beforeAck: aGateAck.promise,
      }),
    );
    const promiseB = evaluateAndRecordArbitration(batchB, (records) =>
      recorder.record(records, {
        id: 'head-b',
        committed: bCommitted,
        beforeAck: bGateAck.promise,
      }),
    );

    await Promise.all([aCommitted.promise, bCommitted.promise]);

    // Conflicting attempt on head A must not block or corrupt head B.
    const conflictResult = await evaluateAndRecordArbitration(conflictA, (records) =>
      recorder.record(records, { id: 'head-a-conflict' }),
    );

    aGateAck.resolve();
    bGateAck.resolve();
    const [resultA, resultB] = await Promise.all([promiseA, promiseB]);

    expect(resultA.status).toBe('complete');
    expect(resultB.status).toBe('complete');
    expect(conflictResult).toEqual({ status: 'incomplete', reason: 'conflict' });
    expect('records' in conflictResult).toBe(false);

    expect(recorder.commitCountFor(batchA)).toBe(1);
    expect(recorder.commitCountFor(batchB)).toBe(1);

    const retainedA = recorder.retainedFor(batchA)!;
    const retainedB = recorder.retainedFor(batchB)!;

    expect(await verifyArbitrationBatchReplay(batchA, retainedA)).toEqual({
      status: 'match',
      checkedRecords: 3,
      discrepancies: [],
      truncated: false,
    });
    expect(await verifyArbitrationBatchReplay(batchB, retainedB)).toEqual({
      status: 'match',
      checkedRecords: 2,
      discrepancies: [],
      truncated: false,
    });
    expect(await verifyArbitrationBatchReplay(batchA, retainedB)).toMatchObject({
      status: 'mismatch',
    });
    expect(await verifyArbitrationBatchReplay(batchB, retainedA)).toMatchObject({
      status: 'mismatch',
    });
  });

  it('rejects invalid overlapping batches before calling the recorder', async () => {
    const recorder = createBarrierRecorder();
    const valid = baseBatch(HEAD_A);
    const committed = deferred();
    const gateAck = deferred();

    const validPromise = evaluateAndRecordArbitration(valid, (records) =>
      recorder.record(records, {
        id: 'valid',
        committed,
        beforeAck: gateAck.promise,
      }),
    );
    await committed.promise;

    const foreignEvidence = structuredClone(valid);
    foreignEvidence.findings[0]!.evidence[0]!.headSha = HEAD_B;
    await expect(
      evaluateAndRecordArbitration(foreignEvidence, (records) =>
        recorder.record(records, { id: 'foreign-evidence' }),
      ),
    ).rejects.toThrow();

    gateAck.resolve();
    const validResult = await validPromise;
    expect(validResult.status).toBe('complete');
    expect(recorder.totalCalls).toBe(1);
    expect(recorder.commitCountFor(valid)).toBe(1);
  });
});
