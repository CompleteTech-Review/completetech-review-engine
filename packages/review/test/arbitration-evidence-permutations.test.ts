import { describe, expect, it, vi } from 'vitest';
import { compareCodepoints } from '@ctr/core';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';

const HEAD_SHA = 'c'.repeat(40);
const TENANT_ID = 'tenant-alpha';
const RUN_ID = 'run-perm-01';
const SHARED_AGENT_ID = 'producer-shared';
const SHARED_SEVERITY = 'blocker' as const;
const SCOPE = { tenantId: TENANT_ID, runId: RUN_ID, headSha: HEAD_SHA };

const BASE_ROSTER = [
  { predecessorId: 'pred-c', agentId: 'reviewer-c' },
  { predecessorId: 'pred-a', agentId: 'reviewer-a' },
  { predecessorId: 'pred-b', agentId: 'reviewer-b' },
];

const BASE_NODE = {
  id: 'consensus-join',
  type: 'consensus' as const,
  dependsOn: ['pred-c', 'pred-a', 'pred-b'],
  config: { strategy: 'majority' as const },
};

/** Deterministic PRNG (Mulberry32) so shuffles are independent and reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function makeEntry(
  findingId: string,
  choices: readonly ('agree' | 'disagree')[],
  extraEvidenceRefs: readonly string[],
  verifier?: {
    verdict: 'confirmed' | 'refuted' | 'inconclusive';
    evidenceLevel: 'test_reproduced' | 'static_tool';
    evidenceRef: string;
  },
): ArbitrationBatch['findings'][number] {
  const finding = {
    id: findingId,
    fingerprint: `fp-${findingId}`,
    agentId: SHARED_AGENT_ID,
    title: `Shared-agent finding ${findingId}`,
    body: `Observed evidence for ${findingId}`,
    severity: SHARED_SEVERITY,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.9,
    file: 'packages/review/src/example.ts',
    status: 'open' as const,
    headSha: HEAD_SHA,
  };
  const verifierRecord = verifier
    ? {
        findingId,
        headSha: HEAD_SHA,
        agentId: 'verifier-independent',
        vendor: 'other-vendor',
        tier: 'verifier',
        verdict: verifier.verdict,
        evidenceLevel: verifier.evidenceLevel,
        evidenceRef: verifier.evidenceRef,
      }
    : undefined;
  return {
    consensus: {
      node: { ...BASE_NODE, dependsOn: [...BASE_NODE.dependsOn] },
      roster: BASE_ROSTER.map((member) => ({ ...member })),
      finding,
      votes: choices.map((vote, idx) => ({
        ...BASE_ROSTER[idx]!,
        findingId,
        vote,
      })),
    },
    producerVendor: 'primary-vendor',
    evidence: [
      ...extraEvidenceRefs.map((ref) => ({ ...SCOPE, findingId, ref })),
      ...(verifierRecord ? [{ ...SCOPE, findingId, ref: verifierRecord.evidenceRef }] : []),
    ],
    ...(verifierRecord ? { verifier: verifierRecord } : {}),
  };
}

function createCanonicalBatch(): ArbitrationBatch {
  return {
    ...SCOPE,
    findings: [
      makeEntry(
        'dispute-veto',
        ['disagree', 'agree', 'disagree'],
        ['artifact:veto:z', 'artifact:veto:a'],
        {
          verdict: 'confirmed',
          evidenceLevel: 'test_reproduced',
          evidenceRef: 'verifier:dispute-veto',
        },
      ),
      makeEntry(
        'dispute-inconclusive',
        ['agree', 'disagree', 'agree'],
        ['artifact:inc:m', 'artifact:inc:b'],
        {
          verdict: 'inconclusive',
          evidenceLevel: 'test_reproduced',
          evidenceRef: 'verifier:dispute-inconclusive',
        },
      ),
      makeEntry(
        'control-undisputed',
        ['agree', 'agree', 'agree'],
        ['artifact:ctrl:y', 'artifact:ctrl:c'],
      ),
    ],
  };
}

function shuffleBatch(batch: ArbitrationBatch, seed: number): ArbitrationBatch {
  const findingsRng = seededRandom(seed);
  const evidenceRng = seededRandom(seed + 101);
  const rosterRng = seededRandom(seed + 202);
  const votesRng = seededRandom(seed + 303);
  const dependsRng = seededRandom(seed + 404);

  return {
    tenantId: batch.tenantId,
    runId: batch.runId,
    headSha: batch.headSha,
    findings: shuffle(batch.findings, findingsRng).map((entry) => ({
      ...entry,
      evidence: shuffle(entry.evidence, evidenceRng),
      consensus: {
        ...entry.consensus,
        node: {
          ...entry.consensus.node,
          dependsOn: shuffle(entry.consensus.node.dependsOn, dependsRng),
        },
        roster: shuffle(entry.consensus.roster, rosterRng),
        votes: shuffle(entry.consensus.votes, votesRng),
      },
    })),
  };
}

function createCapturingRecorder() {
  const captured: ArbitrationRecord[][] = [];
  let saved: string | undefined;
  const recorder = vi.fn(async (records: readonly ArbitrationRecord[]) => {
    captured.push(structuredClone([...records]));
    const serialized = JSON.stringify(records);
    if (saved === undefined) {
      saved = serialized;
      return 'recorded' as const;
    }
    return saved === serialized ? ('replayed' as const) : ('conflict' as const);
  });
  return { recorder, captured };
}

async function evaluateIndividually(
  batch: ArbitrationBatch,
): Promise<Map<string, ArbitrationRecord>> {
  const baseline = new Map<string, ArbitrationRecord>();
  for (const entry of batch.findings) {
    const { recorder, captured } = createCapturingRecorder();
    const result = await evaluateAndRecordArbitration(
      {
        tenantId: batch.tenantId,
        runId: batch.runId,
        headSha: batch.headSha,
        findings: [entry],
      },
      recorder,
    );
    expect(result.status).toBe('complete');
    expect(recorder).toHaveBeenCalledTimes(1);
    expect(captured[0]).toHaveLength(1);
    const record = captured[0]![0]!;
    baseline.set(record.findingId, record);
  }
  return baseline;
}

describe('arbitration evidence attribution under permutations', () => {
  it('matches single-finding canonical records across independently shuffled batches', async () => {
    const base = createCanonicalBatch();
    const baseline = await evaluateIndividually(base);

    expect(baseline.get('control-undisputed')?.arbitration).toBeUndefined();
    expect(baseline.get('control-undisputed')?.consensus.outcome).toBe('accepted');
    expect(baseline.get('dispute-veto')?.arbitration).toMatchObject({
      outcome: 'veto',
      reason: 'reproduced_blocker',
      consensusOutcome: 'accepted',
      verifier: { findingId: 'dispute-veto', evidenceRef: 'verifier:dispute-veto' },
    });
    expect(baseline.get('dispute-inconclusive')?.arbitration).toMatchObject({
      outcome: 'human_review',
      reason: 'verifier_evidence_insufficient',
      consensusOutcome: 'inconclusive',
    });

    const seeds = [1, 7, 42, 99, 2027, 4096];
    let firstCanonical: ArbitrationRecord[] | undefined;

    for (const seed of seeds) {
      const shuffled = shuffleBatch(base, seed);
      const { recorder, captured } = createCapturingRecorder();
      const result = await evaluateAndRecordArbitration(shuffled, recorder);

      expect(result.status).toBe('complete');
      if (result.status !== 'complete') throw new Error('Expected complete batch result');
      expect(recorder).toHaveBeenCalledTimes(1);

      const batchRecords = captured[0]!;
      expect(result.records).toStrictEqual(batchRecords);
      expect(batchRecords.map((r) => r.findingId)).toStrictEqual(
        [...baseline.keys()].sort(compareCodepoints),
      );

      for (const record of batchRecords) {
        const expected = baseline.get(record.findingId);
        expect(expected).toBeDefined();
        expect(record).toStrictEqual(expected);
        expect(record.evidenceRefs).toStrictEqual([...record.evidenceRefs].sort(compareCodepoints));
        expect(record.assessment.consensus.finding.agentId).toBe(SHARED_AGENT_ID);
        expect(record.assessment.consensus.finding.severity).toBe(SHARED_SEVERITY);
      }

      if (firstCanonical === undefined) {
        firstCanonical = batchRecords;
      } else {
        expect(batchRecords).toStrictEqual(firstCanonical);
      }
    }
  });

  it('rejects moving only the verifier reference across findings before calling the recorder', async () => {
    const rawMove = createCanonicalBatch();
    const vetoEntry = rawMove.findings[0]!;
    const inconclusiveEntry = rawMove.findings[1]!;
    const verifierEvidenceIndex = vetoEntry.evidence.findIndex(
      (item) => item.ref === vetoEntry.verifier!.evidenceRef,
    );
    expect(verifierEvidenceIndex).toBeGreaterThanOrEqual(0);
    const [movedEvidence] = vetoEntry.evidence.splice(verifierEvidenceIndex, 1);
    inconclusiveEntry.evidence.push(movedEvidence!);

    const rescopedMove = createCanonicalBatch();
    const rVeto = rescopedMove.findings[0]!;
    const rInconclusive = rescopedMove.findings[1]!;
    const rIdx = rVeto.evidence.findIndex((item) => item.ref === rVeto.verifier!.evidenceRef);
    const [rMoved] = rVeto.evidence.splice(rIdx, 1);
    rInconclusive.evidence.push({ ...rMoved!, findingId: rInconclusive.consensus.finding.id });

    const { recorder, captured } = createCapturingRecorder();
    await expect(evaluateAndRecordArbitration(rawMove, recorder)).rejects.toThrow();
    await expect(evaluateAndRecordArbitration(rescopedMove, recorder)).rejects.toThrow();
    expect(recorder).not.toHaveBeenCalled();
    expect(captured).toHaveLength(0);
  });

  it('rejects a changed evidence runId or duplicated last reference before calling the recorder', async () => {
    const wrongRun = createCanonicalBatch();
    wrongRun.findings[1]!.evidence[0]!.runId = 'run-foreign';

    const duplicateLast = createCanonicalBatch();
    const evidenceList = duplicateLast.findings[0]!.evidence;
    evidenceList.push({ ...evidenceList[evidenceList.length - 1]! });

    const { recorder, captured } = createCapturingRecorder();
    await expect(evaluateAndRecordArbitration(wrongRun, recorder)).rejects.toThrow();
    await expect(evaluateAndRecordArbitration(duplicateLast, recorder)).rejects.toThrow();
    expect(recorder).not.toHaveBeenCalled();
    expect(captured).toHaveLength(0);
  });

  it('returns incomplete without decisions on recorder failure and succeeds on valid replay', async () => {
    const base = createCanonicalBatch();
    const baseline = await evaluateIndividually(base);
    const failingAttempt = shuffleBatch(base, 13);
    const replayAttempt = shuffleBatch(base, 73);

    let failNext = true;
    const captured: ArbitrationRecord[][] = [];
    let saved: string | undefined;
    const recorder = vi.fn(async (records: readonly ArbitrationRecord[]) => {
      captured.push(structuredClone([...records]));
      if (failNext) {
        failNext = false;
        throw new Error('transient recorder failure');
      }
      const serialized = JSON.stringify(records);
      if (saved === undefined) {
        saved = serialized;
        return 'recorded' as const;
      }
      return saved === serialized ? ('replayed' as const) : ('conflict' as const);
    });

    const failed = await evaluateAndRecordArbitration(failingAttempt, recorder);
    expect(failed).toStrictEqual({ status: 'incomplete', reason: 'recording_failed' });
    expect('records' in failed).toBe(false);
    expect(recorder).toHaveBeenCalledTimes(1);

    const replayed = await evaluateAndRecordArbitration(replayAttempt, recorder);
    expect(replayed.status).toBe('complete');
    if (replayed.status !== 'complete') throw new Error('Expected complete replay result');
    expect(recorder).toHaveBeenCalledTimes(2);
    expect(captured[1]).toStrictEqual(captured[0]);
    expect(replayed.records).toStrictEqual(captured[1]);

    for (const record of replayed.records) {
      expect(record).toStrictEqual(baseline.get(record.findingId));
    }

    const idempotentRetry = await evaluateAndRecordArbitration(failingAttempt, recorder);
    expect(idempotentRetry).toStrictEqual(replayed);
    expect(recorder).toHaveBeenCalledTimes(3);
  });
});
