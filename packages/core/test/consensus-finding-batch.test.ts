import { describe, expect, it } from 'vitest';
import {
  evaluateWorkflowConsensus,
  type WorkflowConsensusInput,
} from '../src/workflow-consensus.js';
import {
  evaluateWorkflowConsensusBatch,
  type WorkflowConsensusBatchInput,
} from '../src/consensus-finding-batch.js';

const findings = [
  {
    id: 'ordinary',
    fingerprint: 'fp-ordinary',
    agentId: 'producer',
    title: 'Ordinary finding',
    body: 'Evidence',
    severity: 'medium' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 0.9,
    file: 'ordinary.ts',
    status: 'open' as const,
    headSha: 'a'.repeat(40),
  },
  {
    id: 'critical',
    fingerprint: 'fp-critical',
    agentId: 'producer',
    title: 'Critical blocker',
    body: 'Reproduced evidence',
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.99,
    file: 'critical.ts',
    status: 'open' as const,
    headSha: 'b'.repeat(40),
  },
  {
    id: 'quiet',
    fingerprint: 'fp-quiet',
    agentId: 'producer',
    title: 'No votes',
    body: 'No ballots',
    severity: 'low' as const,
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.6,
    file: 'quiet.ts',
    status: 'open' as const,
    headSha: 'c'.repeat(40),
  },
];
const roster = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const node = {
  id: 'join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};
const record = (
  findingId: string,
  predecessorId: string,
  vote: 'agree' | 'disagree' | 'abstain',
) => ({ predecessorId, agentId: `agent-${predecessorId}`, findingId, vote });
const input = (votes: WorkflowConsensusBatchInput['votes']): WorkflowConsensusBatchInput => ({
  node,
  roster,
  findings,
  votes,
});

describe('workflow consensus finding batch', () => {
  it('partitions a shuffled shared stream and exactly matches isolated evaluations', () => {
    const votes = [
      record('critical', 'c', 'disagree'),
      record('ordinary', 'b', 'agree'),
      record('critical', 'a', 'agree'),
      record('ordinary', 'a', 'agree'),
      record('ordinary', 'c', 'agree'),
    ];
    const result = evaluateWorkflowConsensusBatch(input(votes));
    expect(result.map(({ findingId }) => findingId)).toEqual(['ordinary', 'critical', 'quiet']);
    expect(result[0]).toMatchObject({ outcome: 'accepted', missingPredecessors: [] });
    expect(result[1]).toMatchObject({
      outcome: 'unresolved',
      counts: { agree: 1, disagree: 1, abstain: 0, total: 2 },
      reproducedBlocker: true,
      decision: { blocking: true },
      missingPredecessors: ['b'],
    });
    expect(result[2]).toMatchObject({
      outcome: 'unresolved',
      counts: { agree: 0, disagree: 0, abstain: 0, total: 0 },
      missingPredecessors: ['a', 'b', 'c'],
      reproducedBlocker: false,
    });
    const isolated = findings.map((finding) => {
      const one: WorkflowConsensusInput = {
        node,
        roster,
        finding,
        votes: votes.filter((vote) => vote.findingId === finding.id),
      };
      return evaluateWorkflowConsensus(one);
    });
    expect(result).toEqual(isolated);
  });

  it('keeps abstentions in counts and distinct from missing ballots', () => {
    const result = evaluateWorkflowConsensusBatch(
      input([record('ordinary', 'a', 'agree'), record('ordinary', 'b', 'abstain')]),
    )[0]!;
    expect(result).toMatchObject({
      counts: { agree: 1, disagree: 0, abstain: 1, total: 2 },
      missingPredecessors: ['c'],
    });
  });

  it('is stable under shuffled ballots and does not mutate input', () => {
    const original = input([
      record('critical', 'c', 'disagree'),
      record('ordinary', 'b', 'agree'),
      record('critical', 'a', 'agree'),
    ]);
    const snapshot = structuredClone(original);
    const result = evaluateWorkflowConsensusBatch(original);
    expect(
      evaluateWorkflowConsensusBatch({ ...original, votes: [...original.votes].reverse() }),
    ).toEqual(result);
    expect(original).toEqual(snapshot);
  });

  it('rejects invalid batches as a whole, including duplicate finding or ballot identities', () => {
    const a = record('ordinary', 'a', 'agree');
    for (const bad of [
      { ...input([a]), findings: [...findings, findings[0]!] },
      { ...input([a]), findings: [findings[0]!, { ...findings[1]!, id: 'ordinary' }] },
      input([a, a]),
      input([record('unknown', 'a', 'agree')]),
      input([{ ...a, agentId: 'agent-b' }]),
      input([
        record('ordinary', 'a', 'agree'),
        record('critical', 'b', 'disagree'),
        { ...record('quiet', 'c', 'abstain'), agentId: 'wrong-agent' },
      ]),
      input([{ ...a, vote: 'invalid' } as unknown as WorkflowConsensusBatchInput['votes'][number]]),
    ]) {
      expect(() => evaluateWorkflowConsensusBatch(bad)).toThrow();
    }
  });

  it('bounds finding and vote expansion', () => {
    expect(() =>
      evaluateWorkflowConsensusBatch({ ...input([]), findings: Array(501).fill(findings[0]!) }),
    ).toThrow();
    expect(() =>
      evaluateWorkflowConsensusBatch({
        ...input([]),
        votes: Array(50_001).fill(record('ordinary', 'a', 'agree')),
      }),
    ).toThrow();
  });
});
