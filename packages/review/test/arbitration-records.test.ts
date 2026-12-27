import { describe, expect, it, vi } from 'vitest';
import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from '../src/arbitration-records.js';

const headSha = 'a'.repeat(40);
const scope = { tenantId: 'tenant', runId: 'run', headSha };
const roster = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const node = {
  id: 'join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};
function entry(
  id: string,
  choices: ('agree' | 'disagree')[],
  verified = false,
  severity: 'blocker' | 'medium' = 'blocker',
) {
  const finding = {
    id,
    fingerprint: `fp-${id}`,
    agentId: 'producer',
    title: 'Finding',
    body: 'Evidence',
    severity,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.9,
    file: 'example.ts',
    status: 'open' as const,
    headSha,
  };
  const evidence = { ...scope, findingId: id, ref: `finding:${id}` };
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
      finding,
      votes: choices.map((vote, i) => ({ ...roster[i]!, findingId: id, vote })),
    },
    producerVendor: 'primary',
    evidence: [
      evidence,
      ...(verifier ? [{ ...scope, findingId: id, ref: verifier.evidenceRef }] : []),
    ],
    ...(verifier ? { verifier } : {}),
  };
}
const batch = (): ArbitrationBatch => ({
  ...scope,
  findings: [
    entry('agreement', ['agree', 'agree', 'agree']),
    entry('dissent', ['agree', 'agree', 'disagree'], false, 'medium'),
    entry('veto', ['disagree', 'disagree', 'agree'], true),
    entry('unverified', ['agree', 'disagree', 'disagree']),
  ],
});
function memoryRecorder() {
  let saved: unknown;
  return vi.fn(async (record: unknown) => {
    if (saved === undefined) {
      saved = structuredClone(record);
      return 'recorded' as const;
    }
    return JSON.stringify(saved) === JSON.stringify(record)
      ? ('replayed' as const)
      : ('conflict' as const);
  });
}
describe('arbitration records', () => {
  it('defaults an omitted finding status before dissent is arbitrated and recorded', async () => {
    const input = structuredClone(batch());
    delete input.findings[2]!.consensus.finding.status;
    const recorder = memoryRecorder();
    const result = await evaluateAndRecordArbitration(input, recorder);
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw Error('incomplete');
    expect(result.records.find((r) => r.findingId === 'veto')).toMatchObject({
      assessment: { consensus: { finding: { status: 'open' } } },
      arbitration: { outcome: 'veto' },
    });
    expect(recorder).toHaveBeenCalledOnce();
  });
  it('isolates returned records and recorder data from input and recorder mutations', async () => {
    const input = structuredClone(batch());
    let release!: () => void;
    let saved: unknown;
    const pending = evaluateAndRecordArbitration(input, async (records) => {
      saved = structuredClone(records);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      records[0]!.assessment.consensus.finding.title = 'recorder mutation';
      return 'recorded';
    });
    input.findings[2]!.consensus.finding.severity = 'medium';
    input.findings[0]!.consensus.node.config.strategy = 'all';
    input.findings[0]!.consensus.roster[0]!.agentId = 'changed';
    input.findings[2]!.verifier = { ...input.findings[2]!.verifier!, vendor: 'changed' };
    release();
    const result = await pending;
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw Error('incomplete');
    expect(result.records).toEqual(saved);
    expect(result.records.find((r) => r.findingId === 'veto')).toMatchObject({
      assessment: {
        consensus: { finding: { severity: 'blocker' } },
        verifier: { vendor: 'other' },
      },
      arbitration: { outcome: 'veto' },
    });
  });
  it('records parsed fields on both paths and rejects malformed verifier and vendor data', async () => {
    const input = structuredClone(batch());
    for (const index of [0, 2]) {
      const item = input.findings[index]!;
      Object.assign(item.consensus.finding, { debug: 'private' });
      item.consensus.policy = { minimumSeverity: 'high', debug: 'private' } as never;
      item.producerVendor = ' PRIMARY ';
    }
    const agreeing = input.findings[0]!;
    agreeing.verifier = {
      ...input.findings[2]!.verifier!,
      findingId: 'agreement',
      tier: 'other',
      evidenceRef: 'verifier:agreement',
    };
    agreeing.evidence.push({ ...scope, findingId: 'agreement', ref: 'verifier:agreement' });
    const recorder = memoryRecorder();
    expect((await evaluateAndRecordArbitration(input, recorder)).status).toBe('complete');
    const payload = recorder.mock.calls[0]![0] as ArbitrationRecord[];
    for (const id of ['agreement', 'veto']) {
      const assessment = payload.find((r) => r.findingId === id)!.assessment;
      expect(assessment.consensus.finding).not.toHaveProperty('debug');
      expect(assessment.consensus.policy).not.toHaveProperty('debug');
      expect(assessment.producerVendor).toBe('primary');
    }
    expect(payload.find((r) => r.findingId === 'agreement')!.assessment.verifier).toMatchObject({
      tier: 'other',
    });
    const retry = structuredClone(input);
    for (const item of retry.findings) {
      delete (item.consensus.finding as unknown as Record<string, unknown>).debug;
      if (item.consensus.policy) delete (item.consensus.policy as Record<string, unknown>).debug;
    }
    expect((await evaluateAndRecordArbitration(retry, recorder)).status).toBe('complete');
    const badVerifier = structuredClone(input);
    badVerifier.findings[0]!.verifier = { evidenceRef: 'verifier:agreement' } as never;
    const badVendor = structuredClone(input);
    badVendor.findings[0]!.producerVendor = '  ';
    const never = memoryRecorder();
    await expect(evaluateAndRecordArbitration(badVerifier, never)).rejects.toThrow();
    await expect(evaluateAndRecordArbitration(badVendor, never)).rejects.toThrow();
    expect(never).not.toHaveBeenCalled();
  });
  it('rejects sparse batches before recording', async () => {
    const recorder = memoryRecorder();
    await expect(
      evaluateAndRecordArbitration({ ...scope, findings: new Array(1) }, recorder),
    ).rejects.toThrow();
    const input = batch();
    delete input.findings[1];
    await expect(evaluateAndRecordArbitration(input, recorder)).rejects.toThrow();
    expect(recorder).not.toHaveBeenCalled();
  });
  it('routes mixed consensus, retains evidence and replays independent of order', async () => {
    const input = batch();
    const recorder = memoryRecorder();
    const result = await evaluateAndRecordArbitration(input, recorder);
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw Error('incomplete');
    expect(
      result.records.map((r) => [r.findingId, r.arbitration?.outcome, r.consensus.outcome]),
    ).toEqual([
      ['agreement', undefined, 'accepted'],
      ['dissent', 'human_review', 'accepted'],
      ['unverified', 'human_review', 'unresolved'],
      ['veto', 'veto', 'unresolved'],
    ]);
    expect(result.records.find((r) => r.findingId === 'veto')?.evidenceRefs).toEqual([
      'finding:veto',
      'verifier:veto',
    ]);
    expect(result.records.find((r) => r.findingId === 'unverified')?.arbitration).toMatchObject({
      reason: 'verifier_evidence_missing',
      consensusOutcome: 'inconclusive',
    });
    const reordered = {
      ...input,
      findings: [...input.findings].reverse().map((e) => ({
        ...e,
        evidence: [...e.evidence].reverse(),
        consensus: {
          ...e.consensus,
          roster: [...e.consensus.roster].reverse(),
          votes: [...e.consensus.votes].reverse(),
          node: { ...e.consensus.node, dependsOn: [...e.consensus.node.dependsOn].reverse() },
        },
      })),
    };
    expect(await evaluateAndRecordArbitration(reordered, recorder)).toEqual(result);
    expect(recorder).toHaveBeenCalledTimes(2);
    const changed = batch();
    changed.findings[0]!.evidence[0]!.ref = 'changed';
    expect(await evaluateAndRecordArbitration(changed, recorder)).toEqual({
      status: 'incomplete',
      reason: 'conflict',
    });
  });
  it.each(['tenantId', 'runId', 'headSha', 'findingId'] as const)(
    'rejects foreign evidence by %s before recording',
    async (key) => {
      const input = batch();
      input.findings[0]!.evidence[0]![key] = 'foreign';
      const recorder = memoryRecorder();
      await expect(evaluateAndRecordArbitration(input, recorder)).rejects.toThrow();
      expect(recorder).not.toHaveBeenCalled();
    },
  );
  it('rejects missing verifier evidence, duplicate findings and mismatched finding heads before recording', async () => {
    const recorder = memoryRecorder();
    const missing = batch();
    missing.findings[2]!.evidence.pop();
    await expect(evaluateAndRecordArbitration(missing, recorder)).rejects.toThrow();
    const duplicate = batch();
    duplicate.findings.push(duplicate.findings[0]!);
    await expect(evaluateAndRecordArbitration(duplicate, recorder)).rejects.toThrow();
    const stale = batch();
    stale.findings[0]!.consensus.finding.headSha = 'b'.repeat(40);
    await expect(evaluateAndRecordArbitration(stale, recorder)).rejects.toThrow();
    expect(recorder).not.toHaveBeenCalled();
  });
  it('returns no decisions if recording fails or reports a conflict', async () => {
    expect(
      await evaluateAndRecordArbitration(batch(), async () => {
        throw Error('offline');
      }),
    ).toEqual({ status: 'incomplete', reason: 'recording_failed' });
    expect(await evaluateAndRecordArbitration(batch(), async () => 'conflict')).toEqual({
      status: 'incomplete',
      reason: 'conflict',
    });
  });
});
