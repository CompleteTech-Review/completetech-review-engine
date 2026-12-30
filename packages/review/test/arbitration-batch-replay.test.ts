import { describe, expect, it } from 'vitest';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';
import { verifyArbitrationBatchReplay } from '../src/arbitration-batch-replay.js';

const headSha = 'a'.repeat(40);
const scope = { tenantId: 'tenant', runId: 'run', headSha };
const roster = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const node = {
  id: 'join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};
function entry(id: string, choices: ('agree' | 'disagree')[], verified = false) {
  const verifier = verified
    ? {
        findingId: id,
        headSha,
        agentId: 'verifier',
        vendor: 'other',
        tier: 'verifier',
        verdict: 'confirmed' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: `verifier:${id}`,
      }
    : undefined;
  return {
    consensus: {
      node,
      roster,
      finding: {
        id,
        fingerprint: `fp-${id}`,
        agentId: 'producer',
        title: 'Private finding title',
        body: 'Private evidence body',
        severity: 'blocker' as const,
        evidenceLevel: 'test_reproduced' as const,
        confidence: 0.9,
        file: 'example.ts',
        status: 'open' as const,
        headSha,
      },
      votes: choices.map((vote, i) => ({ ...roster[i]!, findingId: id, vote })),
    },
    producerVendor: 'primary',
    evidence: [
      { ...scope, findingId: id, ref: `finding:${id}` },
      ...(verifier ? [{ ...scope, findingId: id, ref: verifier.evidenceRef }] : []),
    ],
    ...(verifier ? { verifier } : {}),
  };
}
const batch = (): ArbitrationBatch => ({
  ...scope,
  findings: [
    entry('agreement', ['agree', 'agree', 'agree']),
    entry('dissent', ['agree', 'agree', 'disagree']),
    entry('verified-dissent', ['disagree', 'disagree', 'agree'], true),
  ],
});
async function expected() {
  return expectedFor(batch());
}
async function expectedFor(original: ArbitrationBatch) {
  let records: readonly ArbitrationRecord[] = [];
  await evaluateAndRecordArbitration(original, async (captured) => {
    records = structuredClone(captured);
    return 'recorded';
  });
  return records;
}

describe('arbitration batch replay', () => {
  it('matches reordered rows including undisputed, dissenting and human escalation records', async () => {
    const records = (await expected()) as ArbitrationRecord[];
    const reordered = [...records].reverse();
    const result = await verifyArbitrationBatchReplay(batch(), reordered);
    expect(result).toMatchObject({ status: 'match', checkedRecords: 3, discrepancies: [] });
    expect(records.find((row) => row.findingId === 'dissent')?.arbitration?.outcome).toBe(
      'human_review',
    );
    expect(records.find((row) => row.findingId === 'verified-dissent')?.arbitration?.outcome).toBe(
      'veto',
    );
  });

  it('matches explicit undefined optional fields before and after JSON persistence', async () => {
    const original = batch();
    original.findings[0]!.consensus.policy = undefined;
    const records = (await expectedFor(original)) as ArbitrationRecord[];

    expect(await verifyArbitrationBatchReplay(original, records)).toMatchObject({
      status: 'match',
      discrepancies: [],
    });
    expect(
      await verifyArbitrationBatchReplay(original, JSON.parse(JSON.stringify(records))),
    ).toMatchObject({
      status: 'match',
      discrepancies: [],
    });
  });

  it('reports changed verifier details and changed arbitration outcome', async () => {
    const records = (await expected()) as ArbitrationRecord[];
    const changed = structuredClone(records);
    const verifierRow = changed.find((row) => row.findingId === 'verified-dissent')!;
    verifierRow.assessment = {
      ...verifierRow.assessment,
      verifier: { ...verifierRow.assessment.verifier!, vendor: 'altered' },
    };
    const result = await verifyArbitrationBatchReplay(batch(), changed);
    expect(result.discrepancies).toContainEqual({ findingId: 'verified-dissent', kind: 'changed' });
    expect(JSON.stringify(result)).not.toContain('Private evidence body');

    const outcome = structuredClone(records);
    const outcomeRow = outcome.find((row) => row.findingId === 'verified-dissent')!;
    outcomeRow.arbitration = {
      ...outcomeRow.arbitration!,
      outcome: 'human_review',
      reason: 'verifier_evidence_missing',
      consensusOutcome: 'inconclusive',
    } as never;
    expect((await verifyArbitrationBatchReplay(batch(), outcome)).discrepancies).toContainEqual({
      findingId: 'verified-dissent',
      kind: 'changed',
    });
  });

  it('rejects missing, duplicate, foreign and extra records', async () => {
    const records = (await expected()) as ArbitrationRecord[];
    const cases: [unknown[], string][] = [
      [[...records.slice(1)], 'missing'],
      [[...records, structuredClone(records[0]!)], 'duplicate'],
      [[...records, { ...records[0]!, tenantId: 'foreign', findingId: 'foreign' }], 'foreign'],
      [[...records, { ...records[0]!, findingId: 'extra' }], 'extra'],
    ];
    for (const [stored, kind] of cases) {
      const result = await verifyArbitrationBatchReplay(batch(), stored);
      expect(result.status).toBe('mismatch');
      expect(result.discrepancies.map((item) => item.kind)).toContain(kind);
    }
  });
});
