import { describe, expect, it } from 'vitest';
import { computeAgentDecision } from '../src/decision.js';
import {
  evaluateWorkflowConsensusBatch,
  type WorkflowConsensusBatchInput,
} from '../src/consensus-finding-batch.js';

const findings = [
  {
    id: 'ordinary-dissent',
    fingerprint: 'fp-ordinary-dissent',
    agentId: 'producer',
    title: 'Ordinary disagreement',
    body: 'A non-blocking observation with mixed votes.',
    severity: 'medium' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 0.9,
    file: 'ordinary.ts',
    status: 'open' as const,
    headSha: 'a'.repeat(40),
  },
  {
    id: 'reproduced-rejected',
    fingerprint: 'fp-reproduced-rejected',
    agentId: 'producer',
    title: 'Reproduced blocker rejected by voters',
    body: 'A test reproduces this blocker.',
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.99,
    file: 'reproduced.ts',
    status: 'open' as const,
    headSha: 'b'.repeat(40),
  },
  {
    id: 'resolved-blocker',
    fingerprint: 'fp-resolved-blocker',
    agentId: 'producer',
    title: 'Resolved blocker',
    body: 'Previously reproduced, now resolved.',
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.99,
    file: 'resolved.ts',
    status: 'resolved' as const,
    headSha: 'c'.repeat(40),
  },
  {
    id: 'runtime-regression',
    fingerprint: 'fp-runtime-regression',
    agentId: 'producer',
    title: 'Runtime verified regression',
    body: 'A runtime check confirms this regression.',
    severity: 'blocker' as const,
    evidenceLevel: 'runtime_verified' as const,
    confidence: 0.95,
    file: 'runtime.ts',
    status: 'regressed' as const,
    headSha: 'd'.repeat(40),
  },
  {
    id: 'low-confidence',
    fingerprint: 'fp-low-confidence',
    agentId: 'producer',
    title: 'Low confidence observation',
    body: 'Evidence is too uncertain to block.',
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 0.3,
    file: 'uncertain.ts',
    status: 'open' as const,
    headSha: 'e'.repeat(40),
  },
];

const roster = ['a', 'b', 'c'].map((predecessorId) => ({
  predecessorId,
  agentId: `agent-${predecessorId}`,
}));
const node = {
  id: 'consensus',
  type: 'consensus' as const,
  dependsOn: roster.map(({ predecessorId }) => predecessorId),
};
const ballot = (
  findingId: string,
  predecessorId: string,
  vote: 'agree' | 'disagree' | 'abstain',
) => ({ predecessorId, agentId: `agent-${predecessorId}`, findingId, vote });

const votes = [
  ballot('runtime-regression', 'a', 'agree'),
  ballot('ordinary-dissent', 'b', 'disagree'),
  ballot('reproduced-rejected', 'c', 'disagree'),
  ballot('resolved-blocker', 'a', 'agree'),
  ballot('ordinary-dissent', 'a', 'agree'),
  ballot('runtime-regression', 'c', 'disagree'),
  ballot('reproduced-rejected', 'a', 'disagree'),
  ballot('low-confidence', 'a', 'agree'),
  ballot('runtime-regression', 'b', 'agree'),
  ballot('reproduced-rejected', 'b', 'disagree'),
  ballot('resolved-blocker', 'b', 'agree'),
  ballot('ordinary-dissent', 'c', 'agree'),
];

const voteSummary = (items: typeof votes) => ({
  agree: items.filter(({ vote }) => vote === 'agree').length,
  disagree: items.filter(({ vote }) => vote === 'disagree').length,
  abstain: items.filter(({ vote }) => vote === 'abstain').length,
  total: items.length,
});

describe('consensus batch and whole-review decision parity', () => {
  it.each(['all', 'majority'] as const)(
    'preserves per-finding policy decisions and ballot summaries with %s consensus',
    (strategy) => {
      const input: WorkflowConsensusBatchInput = {
        node: { ...node, config: { strategy } },
        roster,
        findings,
        votes,
      };
      const batch = evaluateWorkflowConsensusBatch(input);
      const wholeReview = computeAgentDecision({
        findings,
        votes: votes.map(({ predecessorId: _predecessorId, ...vote }) => vote),
      });

      const wholeEvaluations = new Map(
        wholeReview.findingEvaluations.map((evaluation) => [evaluation.findingId, evaluation]),
      );
      const wholeSummaries = new Map(
        wholeReview.voteSummaries.map((summary) => [summary.findingId, summary]),
      );
      const batchBlockingIds: string[] = [];
      for (const result of batch) {
        const batchEvaluation = result.decision.findingEvaluations.find(
          ({ findingId }) => findingId === result.findingId,
        );
        const wholeEvaluation = wholeEvaluations.get(result.findingId);
        const summary = wholeSummaries.get(result.findingId);
        const expectedSummary = voteSummary(
          votes.filter(({ findingId }) => findingId === result.findingId),
        );

        expect(batchEvaluation).toBeDefined();
        expect(wholeEvaluation).toEqual(batchEvaluation);
        expect(summary ?? { findingId: result.findingId, ...voteSummary([]) }).toEqual({
          findingId: result.findingId,
          ...expectedSummary,
        });
        expect(result.counts).toEqual(expectedSummary);
        expect(result.decision.voteSummary).toEqual(expectedSummary);
        expect(result.missingPredecessors).toEqual(
          roster
            .filter(
              ({ predecessorId }) =>
                !votes.some(
                  (vote) =>
                    vote.findingId === result.findingId && vote.predecessorId === predecessorId,
                ),
            )
            .map(({ predecessorId }) => predecessorId),
        );
        if (batchEvaluation?.blocking) batchBlockingIds.push(result.findingId);
      }

      expect(batch.map(({ findingId }) => findingId)).toEqual(findings.map(({ id }) => id));
      expect(batchBlockingIds.sort()).toEqual(
        wholeReview.findingEvaluations
          .filter(({ blocking }) => blocking)
          .map(({ findingId }) => findingId),
      );
      expect(wholeReview.voteSummary).toEqual(voteSummary(votes));

      const byId = new Map(batch.map((result) => [result.findingId, result]));
      expect(byId.get('reproduced-rejected')).toMatchObject({
        outcome: 'unresolved',
        reproducedBlocker: true,
        counts: { agree: 0, disagree: 3, abstain: 0, total: 3 },
        missingPredecessors: [],
        decision: { outcome: 'blocking', blocking: true },
      });
      expect(byId.get('runtime-regression')).toMatchObject({
        outcome: strategy === 'all' ? 'unresolved' : 'accepted',
        reproducedBlocker: true,
        counts: { agree: 2, disagree: 1, abstain: 0, total: 3 },
        decision: { outcome: 'blocking', blocking: true },
      });
      expect(byId.get('resolved-blocker')).toMatchObject({
        outcome: 'unresolved',
        reproducedBlocker: false,
        counts: { agree: 2, disagree: 0, abstain: 0, total: 2 },
        missingPredecessors: ['c'],
        decision: { outcome: 'non_blocking', blocking: false },
      });
      expect(byId.get('low-confidence')).toMatchObject({
        outcome: 'unresolved',
        reproducedBlocker: false,
        counts: { agree: 1, disagree: 0, abstain: 0, total: 1 },
        missingPredecessors: ['b', 'c'],
        decision: { outcome: 'non_blocking', blocking: false },
      });
      expect(byId.get('ordinary-dissent')).toMatchObject({
        outcome: strategy === 'all' ? 'unresolved' : 'accepted',
        reproducedBlocker: false,
        counts: { agree: 2, disagree: 1, abstain: 0, total: 3 },
        decision: { outcome: 'non_blocking', blocking: false },
      });
    },
  );
});
