import { describe, expect, it } from 'vitest';
import {
  MAX_CONSENSUS_BATCH_FINDINGS,
  MAX_CONSENSUS_BATCH_VOTES,
  evaluateWorkflowConsensusBatch,
  type WorkflowConsensusBatchInput,
} from '../src/consensus-finding-batch.js';

const voterCount = 100;
const roster = Array.from({ length: voterCount }, (_, index) => ({
  predecessorId: `predecessor-${index}`,
  agentId: `agent-${index}`,
}));
const node = {
  id: 'consensus',
  type: 'consensus' as const,
  dependsOn: roster.map(({ predecessorId }) => predecessorId),
  config: { strategy: 'majority' as const },
};

const makeFinding = (index: number, reproduced = false) => ({
  id: `finding-${index}`,
  fingerprint: `fingerprint-${index}`,
  agentId: 'producer',
  title: `Finding ${index}`,
  body: 'Synthetic capacity fixture',
  severity: 'blocker' as const,
  evidenceLevel: reproduced ? ('test_reproduced' as const) : ('model_inferred' as const),
  confidence: 0.9,
  file: `finding-${index}.ts`,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
});

const ballot = (findingId: string, voterIndex: number, vote: 'agree' | 'disagree' | 'abstain') => ({
  findingId,
  predecessorId: `predecessor-${voterIndex}`,
  agentId: `agent-${voterIndex}`,
  vote,
});

describe('reproduced critical finding at consensus batch capacity', () => {
  it('preserves the reproduced blocker at the first, middle and last finding positions', () => {
    const criticalIndexes = new Set([
      0,
      Math.floor((MAX_CONSENSUS_BATCH_FINDINGS - 1) / 2),
      MAX_CONSENSUS_BATCH_FINDINGS - 1,
    ]);
    const findings = Array.from({ length: MAX_CONSENSUS_BATCH_FINDINGS }, (_, index) =>
      makeFinding(index, criticalIndexes.has(index)),
    );
    const votes: WorkflowConsensusBatchInput['votes'] = [];
    for (let voterIndex = 0; voterIndex < voterCount; voterIndex++) {
      for (const finding of findings) {
        votes.push(ballot(finding.id, voterIndex, voterIndex < 51 ? 'disagree' : 'agree'));
      }
    }
    expect(votes).toHaveLength(MAX_CONSENSUS_BATCH_VOTES);

    const results = evaluateWorkflowConsensusBatch({ node, roster, findings, votes });
    expect(results).toHaveLength(MAX_CONSENSUS_BATCH_FINDINGS);
    for (const index of criticalIndexes) {
      const result = results[index]!;
      expect(result).toMatchObject({
        findingId: `finding-${index}`,
        outcome: 'unresolved',
        counts: { agree: 49, disagree: 51, abstain: 0, total: voterCount },
        reproducedBlocker: true,
        decision: { blocking: true },
        missingPredecessors: [],
      });
      expect(result.votes.map(({ predecessorId, agentId }) => [predecessorId, agentId])).toEqual(
        roster
          .map(({ predecessorId, agentId }) => [predecessorId, agentId])
          .sort(([left], [right]) => left!.localeCompare(right!)),
      );
    }

    const comparable = results[1]!;
    expect(comparable).toMatchObject({
      findingId: 'finding-1',
      reproducedBlocker: false,
      decision: { blocking: false },
    });
  }, 30_000);

  it('keeps missing votes and abstentions distinct from the reproduced decision', () => {
    const findings = [makeFinding(0, true), makeFinding(1)];
    const votes = [
      ballot('finding-0', 0, 'disagree'),
      ballot('finding-0', 1, 'abstain'),
      ballot('finding-1', 0, 'disagree'),
      ballot('finding-1', 2, 'abstain'),
    ];
    const smallRoster = roster.slice(0, 3);
    const smallNode = { ...node, dependsOn: smallRoster.map(({ predecessorId }) => predecessorId) };
    const results = evaluateWorkflowConsensusBatch({
      node: smallNode,
      roster: smallRoster,
      findings,
      votes,
    });

    expect(results[0]).toMatchObject({
      counts: { agree: 0, disagree: 1, abstain: 1, total: 2 },
      missingPredecessors: ['predecessor-2'],
      reproducedBlocker: true,
      decision: { blocking: true },
    });
    expect(results[1]).toMatchObject({
      counts: { agree: 0, disagree: 1, abstain: 1, total: 2 },
      missingPredecessors: ['predecessor-1'],
      reproducedBlocker: false,
      decision: { blocking: false },
    });
  });

  it('rejects an excess ballot or a final duplicate assignment as a whole', () => {
    const findings = Array.from({ length: MAX_CONSENSUS_BATCH_FINDINGS }, (_, index) =>
      makeFinding(index, index === 0),
    );
    const fullVotes: WorkflowConsensusBatchInput['votes'] = [];
    for (let voterIndex = 0; voterIndex < voterCount; voterIndex++) {
      for (const finding of findings) fullVotes.push(ballot(finding.id, voterIndex, 'disagree'));
    }
    expect(() =>
      evaluateWorkflowConsensusBatch({
        node,
        roster,
        findings,
        votes: [...fullVotes, ballot(findings[0]!.id, 0, 'agree')],
      }),
    ).toThrow();

    const oneShort = fullVotes.slice(0, -1);
    expect(() =>
      evaluateWorkflowConsensusBatch({
        node,
        roster,
        findings,
        votes: [...oneShort, ballot(findings[0]!.id, 0, 'agree')],
      }),
    ).toThrow('Duplicate consensus vote');
  });
});
