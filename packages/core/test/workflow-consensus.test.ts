import { describe, expect, it } from 'vitest';
import { evaluateWorkflowConsensus, type WorkflowConsensusInput } from '../src/index.js';

const finding = {
  id: 'finding',
  fingerprint: 'fp',
  agentId: 'producer',
  title: 'Finding',
  body: 'Evidence',
  severity: 'blocker' as const,
  evidenceLevel: 'test_reproduced' as const,
  confidence: 0.95,
  file: 'example.ts',
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};
const roster = ['a', 'b', 'c'].map((id) => ({ predecessorId: id, agentId: `agent-${id}` }));
const node = {
  id: 'join',
  type: 'consensus' as const,
  dependsOn: ['a', 'b', 'c'],
  config: { strategy: 'majority' as const },
};
const record = (id: string, vote: 'agree' | 'disagree' | 'abstain') => ({
  predecessorId: id,
  agentId: `agent-${id}`,
  findingId: finding.id,
  vote,
});
const input = (votes: WorkflowConsensusInput['votes']): WorkflowConsensusInput => ({
  node,
  roster,
  finding,
  votes,
});

describe('workflow consensus', () => {
  it('uses full roster majority and retains dissent, abstention, and the policy decision', () => {
    const result = evaluateWorkflowConsensus(
      input([record('a', 'agree'), record('b', 'agree'), record('c', 'disagree')]),
    );
    expect(result).toMatchObject({
      outcome: 'accepted',
      counts: { agree: 2, disagree: 1, abstain: 0, total: 3 },
      missingPredecessors: [],
      decision: { blocking: true },
      reproducedBlocker: true,
    });
    expect(result.votes.map((v) => v.predecessorId)).toEqual(['a', 'b', 'c']);
    expect(
      evaluateWorkflowConsensus(
        input([record('a', 'agree'), record('b', 'abstain'), record('c', 'disagree')]),
      ).outcome,
    ).toBe('unresolved');
  });
  it('requires complete records and unanimous agreement for all', () => {
    const allNode = { ...node, config: { strategy: 'all' as const } };
    expect(
      evaluateWorkflowConsensus({
        ...input([record('a', 'agree'), record('b', 'agree')]),
        node: allNode,
      }),
    ).toMatchObject({ outcome: 'unresolved', missingPredecessors: ['c'] });
    expect(
      evaluateWorkflowConsensus({
        ...input(roster.map((r) => record(r.predecessorId, 'agree'))),
        node: allNode,
      }).outcome,
    ).toBe('accepted');
    expect(
      evaluateWorkflowConsensus({
        ...input([record('a', 'agree'), record('b', 'agree'), record('c', 'abstain')]),
        node: allNode,
      }).outcome,
    ).toBe('unresolved');
    expect(
      evaluateWorkflowConsensus(input([record('a', 'agree'), record('b', 'agree')])).outcome,
    ).toBe('unresolved');
  });
  it('leaves an even split unresolved and does not count abstentions as agreement', () => {
    const twoNode = { ...node, dependsOn: ['a', 'b'] };
    const twoRoster = roster.slice(0, 2);
    for (const second of ['disagree', 'abstain'] as const) {
      const result = evaluateWorkflowConsensus({
        ...input([record('a', 'agree'), record('b', second)]),
        node: twoNode,
        roster: twoRoster,
      });
      expect(result.outcome).toBe('unresolved');
      expect(result.counts[second]).toBe(1);
    }
  });
  it('keeps a reproduced blocker visible when every voter disagrees, including incomplete records', () => {
    for (const votes of [roster.map((r) => record(r.predecessorId, 'disagree')), []]) {
      expect(evaluateWorkflowConsensus(input(votes))).toMatchObject({
        outcome: 'unresolved',
        reproducedBlocker: true,
        decision: { outcome: 'blocking' },
      });
    }
  });
  it('is deterministic across record, roster, and dependency permutations without mutating input', () => {
    const original = input([record('c', 'abstain'), record('a', 'agree'), record('b', 'agree')]);
    const snapshot = structuredClone(original);
    const result = evaluateWorkflowConsensus(original);
    expect(
      evaluateWorkflowConsensus({
        ...original,
        roster: [...roster].reverse(),
        node: { ...node, dependsOn: [...node.dependsOn].reverse() },
        votes: [...original.votes].reverse(),
      }),
    ).toEqual(result);
    expect(original).toEqual(snapshot);
  });
  it('rejects duplicate, foreign, mismatched and malformed voter identities and rosters', () => {
    const a = record('a', 'agree');
    for (const votes of [
      [a, a],
      [record('x', 'agree')],
      [{ ...a, agentId: 'agent-b' }],
      [{ ...a, findingId: 'other' }],
      [{ ...a, vote: 'other' }],
    ]) {
      expect(() =>
        evaluateWorkflowConsensus({ ...input([]), votes } as WorkflowConsensusInput),
      ).toThrow();
    }
    for (const badRoster of [
      roster.slice(1),
      [...roster, roster[0]!],
      [roster[0]!, { ...roster[1]!, agentId: roster[0]!.agentId }, roster[2]!],
      [...roster.slice(0, 2), { predecessorId: 'x', agentId: 'agent-x' }],
    ]) {
      expect(() => evaluateWorkflowConsensus({ ...input([]), roster: badRoster })).toThrow();
    }
    expect(() =>
      evaluateWorkflowConsensus({ ...input([]), node: { ...node, dependsOn: ['a', 'a', 'c'] } }),
    ).toThrow();
    expect(() =>
      evaluateWorkflowConsensus({ ...input([]), node: { ...node, dependsOn: ['join', 'b', 'c'] } }),
    ).toThrow();
  });
  it('does not change blocking authority when policy or finding state differs', () => {
    const result = evaluateWorkflowConsensus({
      ...input(roster.map((r) => record(r.predecessorId, 'disagree'))),
      finding: { ...finding, status: 'resolved' },
    });
    expect(result).toMatchObject({
      outcome: 'unresolved',
      reproducedBlocker: false,
      decision: { blocking: false },
    });
    const strict = evaluateWorkflowConsensus({
      ...input([]),
      policy: {
        minimumEvidenceLevel: 'runtime_verified',
        minimumSeverity: 'high',
        minimumConfidence: 0.7,
      },
    });
    expect(strict).toMatchObject({ reproducedBlocker: true, decision: { blocking: false } });
  });
});
