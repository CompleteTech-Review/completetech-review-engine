import { describe, expect, it } from 'vitest';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';
import { verifyArbitrationBatchReplay } from '../src/arbitration-batch-replay.js';

const MAX_RECORDS = 1_000;
const MAX_DISCREPANCIES = 100;

const HEAD_SHA = 'b'.repeat(40);
const FOREIGN_HEAD_SHA = 'c'.repeat(40);
const SCOPE = { tenantId: 'tenant-alpha', runId: 'run-overflow', headSha: HEAD_SHA };
const ROSTER = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const NODE = {
  id: 'consensus-join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};

const SENTINEL_TITLE = 'SENTINEL-RAW-TITLE-DO-NOT-ECHO';
const SENTINEL_BODY = 'SENTINEL-RAW-EVIDENCE-BODY-DO-NOT-ECHO';
const SENTINEL_EVIDENCE_REF = 'SENTINEL-EVIDENCE-REF-DO-NOT-ECHO';
const FOREIGN_TENANT = 'SENTINEL-FOREIGN-TENANT-DO-NOT-ECHO';
const FOREIGN_RUN = 'SENTINEL-FOREIGN-RUN-DO-NOT-ECHO';
const FOREIGN_FINDING = 'SENTINEL-FOREIGN-FINDING-DO-NOT-ECHO';
const FOREIGN_PAYLOAD = 'SENTINEL-FOREIGN-PAYLOAD-DO-NOT-ECHO';

type FindingKind = 'human_escalation' | 'unresolved_dispute' | 'reproduced_blocker';

function buildEntry(index: number, kind: FindingKind) {
  const id = `finding-${String(index).padStart(4, '0')}`;
  const isReproducedBlocker = kind === 'reproduced_blocker';
  const isUnresolvedDispute = kind === 'unresolved_dispute';

  const verifier = isReproducedBlocker
    ? {
        findingId: id,
        headSha: HEAD_SHA,
        agentId: 'independent-verifier',
        vendor: 'vendor-verifier',
        tier: 'verifier',
        verdict: 'confirmed' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: `${SENTINEL_EVIDENCE_REF}:verifier:${id}`,
      }
    : isUnresolvedDispute
      ? {
          findingId: id,
          headSha: HEAD_SHA,
          agentId: 'independent-verifier',
          vendor: 'vendor-verifier',
          tier: 'verifier',
          verdict: 'inconclusive' as const,
          evidenceLevel: 'test_reproduced' as const,
          evidenceRef: `${SENTINEL_EVIDENCE_REF}:verifier:${id}`,
        }
      : undefined;

  const choices: ('agree' | 'disagree')[] = isReproducedBlocker
    ? index % 6 === 2
      ? ['disagree', 'disagree', 'disagree']
      : ['disagree', 'disagree', 'agree']
    : ['agree', 'disagree', 'disagree'];

  return {
    consensus: {
      node: NODE,
      roster: ROSTER,
      finding: {
        id,
        fingerprint: `fp-${id}`,
        agentId: 'producer-agent',
        title: `${SENTINEL_TITLE}:${id}`,
        body: `${SENTINEL_BODY}:${id}`,
        severity: 'blocker' as const,
        evidenceLevel: 'test_reproduced' as const,
        confidence: 0.9,
        file: `src/module-${index}.ts`,
        status: 'open' as const,
        headSha: HEAD_SHA,
      },
      votes: choices.map((vote, i) => ({ ...ROSTER[i]!, findingId: id, vote })),
    },
    producerVendor: 'vendor-primary',
    evidence: [
      { ...SCOPE, findingId: id, ref: `${SENTINEL_EVIDENCE_REF}:finding:${id}` },
      ...(verifier ? [{ ...SCOPE, findingId: id, ref: verifier.evidenceRef }] : []),
    ],
    ...(verifier ? { verifier } : {}),
  };
}

function kindForIndex(index: number): FindingKind {
  const bucket = index % 3;
  if (bucket === 0) return 'human_escalation';
  if (bucket === 1) return 'unresolved_dispute';
  return 'reproduced_blocker';
}

function buildBatch(count: number): ArbitrationBatch {
  return {
    ...SCOPE,
    findings: Array.from({ length: count }, (_, index) => buildEntry(index, kindForIndex(index))),
  };
}

function createLocalStore() {
  const store = new Map<string, ArbitrationRecord[]>();
  const key = (tenantId: string, runId: string, headSha: string) =>
    `${tenantId}::${runId}::${headSha}`;
  const record = async (records: readonly ArbitrationRecord[]) => {
    if (records.length === 0) return 'conflict' as const;
    const first = records[0]!;
    const bucket = key(first.tenantId, first.runId, first.headSha);
    if (store.has(bucket)) return 'conflict' as const;
    store.set(bucket, structuredClone(records) as ArbitrationRecord[]);
    return 'recorded' as const;
  };
  const read = (tenantId: string, runId: string, headSha: string): ArbitrationRecord[] => {
    const rows = store.get(key(tenantId, runId, headSha));
    if (!rows) throw new Error('Missing stored arbitration batch');
    return JSON.parse(JSON.stringify(rows)) as ArbitrationRecord[];
  };
  return { record, read };
}

function makeForeignRow(template: ArbitrationRecord, index: number) {
  return {
    ...structuredClone(template),
    tenantId: `${FOREIGN_TENANT}-${index}`,
    runId: `${FOREIGN_RUN}-${index}`,
    headSha: FOREIGN_HEAD_SHA,
    findingId: `${FOREIGN_FINDING}-${index}`,
    extraDetails: `${FOREIGN_PAYLOAD}-${index}`,
  };
}

function assertBoundedCleanDiagnostics(
  result: Awaited<ReturnType<typeof verifyArbitrationBatchReplay>>,
  expectedIds: Set<string>,
) {
  expect(result.discrepancies.length).toBeLessThanOrEqual(MAX_DISCREPANCIES);
  const serialized = JSON.stringify(result);
  for (const secret of [
    SENTINEL_TITLE,
    SENTINEL_BODY,
    SENTINEL_EVIDENCE_REF,
    FOREIGN_TENANT,
    FOREIGN_RUN,
    FOREIGN_FINDING,
    FOREIGN_PAYLOAD,
  ]) {
    expect(serialized).not.toContain(secret);
  }
  for (const entry of result.discrepancies) {
    const keys = Object.keys(entry).sort();
    expect(keys === undefined ? false : keys.every((k) => k === 'kind' || k === 'findingId')).toBe(
      true,
    );
    if (entry.kind === 'foreign') {
      expect(entry.findingId).toBeUndefined();
    }
    if (entry.findingId !== undefined) {
      expect(expectedIds.has(entry.findingId)).toBe(true);
    }
  }
}

function countByKind(discrepancies: readonly { kind: string }[]) {
  const counts: Record<string, number> = {};
  for (const item of discrepancies) {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  }
  return counts;
}

describe('arbitration batch replay discrepancy overflow', () => {
  it('preserves reproduced blockers under opposing votes across a mixed batch', async () => {
    const batch = buildBatch(12);
    const local = createLocalStore();
    const evaluation = await evaluateAndRecordArbitration(batch, local.record);
    expect(evaluation.status).toBe('complete');

    const stored = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);
    expect(stored).toHaveLength(12);

    const outcomes = stored.map((row) => row.arbitration?.outcome);
    expect(outcomes.filter((o) => o === 'veto')).toHaveLength(4);
    expect(outcomes.filter((o) => o === 'human_review')).toHaveLength(8);

    const humanEscalations = stored.filter(
      (row) => row.arbitration?.reason === 'verifier_evidence_missing',
    );
    const unresolvedDisputes = stored.filter(
      (row) => row.arbitration?.reason === 'verifier_evidence_insufficient',
    );
    const reproducedBlockers = stored.filter(
      (row) => row.arbitration?.reason === 'reproduced_blocker',
    );

    expect(humanEscalations).toHaveLength(4);
    expect(unresolvedDisputes).toHaveLength(4);
    expect(reproducedBlockers).toHaveLength(4);

    for (const row of [...humanEscalations, ...unresolvedDisputes]) {
      expect(row.arbitration?.outcome).toBe('human_review');
      if (row.arbitration?.outcome === 'human_review') {
        expect(row.arbitration.consensusOutcome).toBe('inconclusive');
      }
    }

    for (const row of reproducedBlockers) {
      expect(row.arbitration?.outcome).toBe('veto');
      if (row.arbitration?.outcome === 'veto') {
        expect(row.arbitration.reason).toBe('reproduced_blocker');
        expect(row.arbitration.consensusOutcome).toBe('accepted');
        expect(row.arbitration.dissentingAgentIds.length).toBeGreaterThanOrEqual(2);
      }
    }

    // Confirm unanimous opposing votes still cannot clear a reproduced blocker.
    const allDisagreeBlocker = reproducedBlockers.find(
      (row) => row.arbitration?.dissentingAgentIds.length === 3,
    );
    expect(allDisagreeBlocker).toBeDefined();
    expect(allDisagreeBlocker?.arbitration?.outcome).toBe('veto');

    const replay = await verifyArbitrationBatchReplay(batch, stored);
    expect(replay).toEqual({
      status: 'match',
      checkedRecords: 12,
      discrepancies: [],
      truncated: false,
    });
  });

  it('reports exactly 100 mixed discrepancies without truncation and recovers on clean replay', async () => {
    const batch = buildBatch(120);
    const expectedIds = new Set(batch.findings.map((entry) => entry.consensus.finding.id));
    const local = createLocalStore();
    expect((await evaluateAndRecordArbitration(batch, local.record)).status).toBe('complete');

    const clean = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);
    // 25 missing + 25 changed + 25 duplicate + 25 foreign = 100 discrepancies.
    const retained: unknown[] = structuredClone(clean.slice(25));
    for (let i = 0; i < 25; i++) {
      const row = retained[i] as ArbitrationRecord;
      row.evidenceRefs = [...row.evidenceRefs, `${SENTINEL_EVIDENCE_REF}:mutated:${i}`];
    }
    for (let i = 0; i < 25; i++) {
      retained.push(structuredClone(clean[25 + 25 + i]!));
    }
    for (let i = 0; i < 25; i++) {
      retained.push(makeForeignRow(clean[0]!, i));
    }

    const result = await verifyArbitrationBatchReplay(batch, retained);
    expect(result.status).toBe('mismatch');
    expect(result.checkedRecords).toBe(120);
    expect(result.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(result.truncated).toBe(false);
    expect(countByKind(result.discrepancies)).toEqual({
      changed: 25,
      duplicate: 25,
      foreign: 25,
      missing: 25,
    });
    assertBoundedCleanDiagnostics(result, expectedIds);

    const recovery = await verifyArbitrationBatchReplay(batch, clean);
    expect(recovery).toEqual({
      status: 'match',
      checkedRecords: 120,
      discrepancies: [],
      truncated: false,
    });
  });

  it('truncates at 101 mixed discrepancies and leaves subsequent clean replay passing', async () => {
    const batch = buildBatch(120);
    const expectedIds = new Set(batch.findings.map((entry) => entry.consensus.finding.id));
    const local = createLocalStore();
    expect((await evaluateAndRecordArbitration(batch, local.record)).status).toBe('complete');

    const clean = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);
    // 25 missing + 25 changed + 25 duplicate + 26 foreign = 101 discrepancies.
    const retained: unknown[] = structuredClone(clean.slice(25));
    for (let i = 0; i < 25; i++) {
      const row = retained[i] as ArbitrationRecord;
      row.assessment = { ...row.assessment, producerVendor: 'vendor-tampered' };
    }
    for (let i = 0; i < 25; i++) {
      retained.push(structuredClone(clean[25 + 25 + i]!));
    }
    for (let i = 0; i < 26; i++) {
      retained.push(makeForeignRow(clean[0]!, i));
    }

    const result = await verifyArbitrationBatchReplay(batch, retained);
    expect(result.status).toBe('mismatch');
    expect(result.checkedRecords).toBe(120);
    expect(result.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(result.truncated).toBe(true);
    assertBoundedCleanDiagnostics(result, expectedIds);

    const recovery = await verifyArbitrationBatchReplay(batch, clean);
    expect(recovery).toEqual({
      status: 'match',
      checkedRecords: 120,
      discrepancies: [],
      truncated: false,
    });
  });

  it('detects late discrepancies after a long matching prefix at 100 and 101', async () => {
    const prefixLength = 150;
    const totalExpected = 250;
    const batch = buildBatch(totalExpected);
    const expectedIds = new Set(batch.findings.map((entry) => entry.consensus.finding.id));
    const local = createLocalStore();
    expect((await evaluateAndRecordArbitration(batch, local.record)).status).toBe('complete');

    const clean = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);

    // Exactly 100 late discrepancies: 150 matching prefix + 50 changed + 25 duplicate + 25 foreign.
    const exactlyLimit: unknown[] = [
      ...structuredClone(clean.slice(0, prefixLength)),
      ...structuredClone(clean.slice(prefixLength)).map((row, idx) =>
        idx < 50 ? { ...row, evidenceRefs: [...row.evidenceRefs, 'mutated-late'] } : row,
      ),
      ...structuredClone(clean.slice(prefixLength, prefixLength + 25)),
      ...Array.from({ length: 25 }, (_, i) => makeForeignRow(clean[0]!, i)),
    ];

    const atLimit = await verifyArbitrationBatchReplay(batch, exactlyLimit);
    expect(atLimit.status).toBe('mismatch');
    expect(atLimit.checkedRecords).toBe(totalExpected);
    expect(atLimit.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(atLimit.truncated).toBe(false);
    expect(countByKind(atLimit.discrepancies)).toEqual({
      changed: 50,
      duplicate: 25,
      foreign: 25,
    });
    assertBoundedCleanDiagnostics(atLimit, expectedIds);

    // One beyond the limit: append one extra foreign record after the 100 late discrepancies.
    const beyondLimit = [...exactlyLimit, makeForeignRow(clean[0]!, 999)];
    const overLimit = await verifyArbitrationBatchReplay(batch, beyondLimit);
    expect(overLimit.status).toBe('mismatch');
    expect(overLimit.checkedRecords).toBe(totalExpected);
    expect(overLimit.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(overLimit.truncated).toBe(true);
    assertBoundedCleanDiagnostics(overLimit, expectedIds);

    const recovery = await verifyArbitrationBatchReplay(batch, clean);
    expect(recovery).toEqual({
      status: 'match',
      checkedRecords: totalExpected,
      discrepancies: [],
      truncated: false,
    });
  });

  it('handles reordered JSON-round-tripped records for both clean and overflowing replays', async () => {
    const batch = buildBatch(140);
    const expectedIds = new Set(batch.findings.map((entry) => entry.consensus.finding.id));
    const local = createLocalStore();
    expect((await evaluateAndRecordArbitration(batch, local.record)).status).toBe('complete');

    const clean = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);
    const reversed = [...clean].reverse();

    expect(await verifyArbitrationBatchReplay(batch, reversed)).toEqual({
      status: 'match',
      checkedRecords: 140,
      discrepancies: [],
      truncated: false,
    });

    // Reordered with 101 discrepancies: 26 missing + 25 changed + 25 duplicate + 25 foreign.
    const retained: unknown[] = structuredClone(reversed.slice(26));
    for (let i = 0; i < 25; i++) {
      const row = retained[i] as ArbitrationRecord;
      row.evidenceRefs = [...row.evidenceRefs, `${SENTINEL_EVIDENCE_REF}:reordered:${i}`];
    }
    for (let i = 0; i < 25; i++) {
      retained.push(structuredClone(reversed[26 + 25 + i]!));
    }
    for (let i = 0; i < 25; i++) {
      retained.push(makeForeignRow(clean[0]!, i));
    }

    const mismatch = await verifyArbitrationBatchReplay(batch, retained);
    expect(mismatch.status).toBe('mismatch');
    expect(mismatch.checkedRecords).toBe(140);
    expect(mismatch.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(mismatch.truncated).toBe(true);
    assertBoundedCleanDiagnostics(mismatch, expectedIds);

    expect(await verifyArbitrationBatchReplay(batch, reversed)).toEqual({
      status: 'match',
      checkedRecords: 140,
      discrepancies: [],
      truncated: false,
    });
  });

  it('verifies clean replay, discrepancy truncation, and overflow rejection at the 1000-record input limit', async () => {
    const batch = buildBatch(MAX_RECORDS);
    const expectedIds = new Set(batch.findings.map((entry) => entry.consensus.finding.id));
    const local = createLocalStore();
    expect((await evaluateAndRecordArbitration(batch, local.record)).status).toBe('complete');

    const clean = local.read(SCOPE.tenantId, SCOPE.runId, SCOPE.headSha);
    expect(clean).toHaveLength(MAX_RECORDS);
    const reordered = [...clean].reverse();

    const cleanAtLimit = await verifyArbitrationBatchReplay(batch, reordered);
    expect(cleanAtLimit).toEqual({
      status: 'match',
      checkedRecords: MAX_RECORDS,
      discrepancies: [],
      truncated: false,
    });

    // Exactly 1000 retained rows where 101 are foreign and 101 expected rows are missing.
    const overflowingAtLimit: unknown[] = [
      ...structuredClone(clean.slice(0, MAX_RECORDS - 101)),
      ...Array.from({ length: 101 }, (_, i) => makeForeignRow(clean[0]!, i)),
    ];
    expect(overflowingAtLimit).toHaveLength(MAX_RECORDS);
    const mismatchAtLimit = await verifyArbitrationBatchReplay(batch, overflowingAtLimit);
    expect(mismatchAtLimit.status).toBe('mismatch');
    expect(mismatchAtLimit.checkedRecords).toBe(MAX_RECORDS);
    expect(mismatchAtLimit.discrepancies).toHaveLength(MAX_DISCREPANCIES);
    expect(mismatchAtLimit.truncated).toBe(true);
    assertBoundedCleanDiagnostics(mismatchAtLimit, expectedIds);

    // One record beyond the 1000-record input ceiling returns a single bounded invalid diagnostic.
    const overInputLimit: unknown[] = [...clean, makeForeignRow(clean[0]!, 1001)];
    expect(overInputLimit).toHaveLength(MAX_RECORDS + 1);
    const rejected = await verifyArbitrationBatchReplay(batch, overInputLimit);
    expect(rejected).toEqual({
      status: 'mismatch',
      checkedRecords: MAX_RECORDS,
      discrepancies: [{ kind: 'invalid' }],
      truncated: false,
    });
    assertBoundedCleanDiagnostics(rejected, expectedIds);

    const recovery = await verifyArbitrationBatchReplay(batch, reordered);
    expect(recovery).toEqual({
      status: 'match',
      checkedRecords: MAX_RECORDS,
      discrepancies: [],
      truncated: false,
    });
  });
});
