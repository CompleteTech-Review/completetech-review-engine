import { describe, expect, it } from 'vitest';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';
import { evaluateAndReadBackArbitration } from '../src/arbitration-receipt-readback.js';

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

async function storedRecords(original: ArbitrationBatch): Promise<readonly ArbitrationRecord[]> {
  let records: readonly ArbitrationRecord[] = [];
  await evaluateAndRecordArbitration(original, async (evaluated) => {
    records = structuredClone(evaluated);
    return 'recorded';
  });
  return records;
}

describe('arbitration receipt readback', () => {
  it('accepts an accepted write with a lost acknowledgement after exact readback', async () => {
    let store: readonly ArbitrationRecord[] = [];
    const readScopes: unknown[] = [];
    const result = await evaluateAndReadBackArbitration(
      batch(),
      async (records) => {
        expect(records).toHaveLength(3);
        store = structuredClone(records);
        throw new Error('acknowledgement lost');
      },
      async (readScope) => {
        readScopes.push(readScope);
        return store;
      },
    );
    expect(result).toMatchObject({ status: 'complete', source: 'readback' });
    expect(readScopes).toEqual([scope]);
  });

  it('accepts reordered persisted rows after a replay response', async () => {
    const saved = await storedRecords(batch());
    const result = await evaluateAndReadBackArbitration(
      batch(),
      async () => 'replayed',
      async () => [...saved].reverse(),
    );
    expect(result).toMatchObject({ status: 'complete', source: 'readback' });
  });

  it('checks verifier evidence and resulting human review and veto decisions', async () => {
    const original = batch();
    const saved = await storedRecords(original);
    expect(saved.find((row) => row.findingId === 'dissent')?.arbitration?.outcome).toBe(
      'human_review',
    );
    expect(saved.find((row) => row.findingId === 'verified-dissent')?.arbitration?.outcome).toBe(
      'veto',
    );
    const changed = structuredClone(saved);
    const changedVerifier = changed.find((row) => row.findingId === 'verified-dissent')!;
    changedVerifier.assessment = {
      ...changedVerifier.assessment,
      verifier: { ...changedVerifier.assessment.verifier!, evidenceRef: 'verifier:changed' },
    };
    const result = await evaluateAndReadBackArbitration(
      original,
      async () => 'replayed',
      async () => changed,
    );
    expect(result).toMatchObject({ status: 'conflict', reason: 'readback_mismatch' });
    expect(JSON.stringify(result)).not.toContain('Private evidence body');
  });

  it('reports missing, duplicate and another-head records as conflicts', async () => {
    const saved = await storedRecords(batch());
    const cases: readonly unknown[][] = [
      saved.slice(1),
      [...saved, structuredClone(saved[0]!)],
      saved.map((row) => ({ ...row, headSha: 'b'.repeat(40) })),
    ];
    for (const retained of cases) {
      const result = await evaluateAndReadBackArbitration(
        batch(),
        async () => 'replayed',
        async () => retained,
      );
      expect(result).toMatchObject({ status: 'conflict', reason: 'readback_mismatch' });
    }
  });

  it('returns unavailable when the authorized scoped read fails and never reads after a new write', async () => {
    let readCount = 0;
    const unavailable = await evaluateAndReadBackArbitration(
      batch(),
      async () => 'replayed',
      async () => {
        readCount++;
        throw new Error('store unavailable');
      },
    );
    expect(unavailable).toEqual({ status: 'unavailable', reason: 'readback_failed' });
    const recorded = await evaluateAndReadBackArbitration(
      batch(),
      async () => 'recorded',
      async () => {
        readCount++;
        return [];
      },
    );
    expect(recorded.status).toBe('complete');
    expect(readCount).toBe(1);
  });
});
