import { describe, expect, it } from 'vitest';
import {
  deriveWorkflowState,
  evaluateWorkflowConsensus,
  mapWorkflowStateToCheck,
  type Finding,
  type WorkflowConsensusInput,
} from '../src/index.js';

const finding = {
  id: 'finding-blocker',
  fingerprint: 'fp-blocker',
  agentId: 'producer',
  title: 'Reproduced request failure',
  body: 'The test reproduces a request failure.',
  severity: 'blocker' as const,
  evidenceLevel: 'test_reproduced' as const,
  confidence: 0.95,
  file: 'src/request.ts',
  line: 12,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};

const roster = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
  predecessorId: id,
  agentId: `agent-${id}`,
}));

const record = (predecessorId: string, vote: 'agree' | 'disagree' | 'abstain') => ({
  predecessorId,
  agentId: `agent-${predecessorId}`,
  findingId: finding.id,
  vote,
});

function input(
  strategy: 'all' | 'majority',
  votes: WorkflowConsensusInput['votes'],
  activeFinding: Finding = finding,
): WorkflowConsensusInput {
  return {
    node: {
      id: 'consensus',
      type: 'consensus',
      dependsOn: roster.map(({ predecessorId }) => predecessorId),
      config: { strategy },
    },
    roster,
    finding: activeFinding,
    votes,
  };
}

describe('reproduced blocker through consensus workflow and check mapping', () => {
  it.each([
    {
      strategy: 'all' as const,
      votes: [
        record('a', 'agree'),
        record('b', 'disagree'),
        record('c', 'abstain'),
        record('d', 'agree'),
        record('e', 'agree'),
      ],
      outcome: 'unresolved' as const,
    },
    {
      strategy: 'majority' as const,
      votes: [
        record('a', 'agree'),
        record('b', 'agree'),
        record('c', 'agree'),
        record('d', 'disagree'),
        record('e', 'abstain'),
      ],
      outcome: 'accepted' as const,
    },
  ])('keeps an active blocker non-passing with $strategy and voter order changes', (scenario) => {
    const result = evaluateWorkflowConsensus(input(scenario.strategy, scenario.votes));
    const reversed = evaluateWorkflowConsensus(
      input(scenario.strategy, [...scenario.votes].reverse()),
    );

    expect(result).toEqual(reversed);
    expect(result).toMatchObject({
      outcome: scenario.outcome,
      reproducedBlocker: true,
      counts: { total: 5, disagree: 1, abstain: 1 },
      missingPredecessors: [],
      decision: {
        outcome: 'blocking',
        blocking: true,
        findingEvaluations: [{ findingId: finding.id, blocking: true }],
      },
    });

    const workflow = deriveWorkflowState({ decision: result.decision });
    expect(workflow.state).toBe('changes_requested');
    expect(workflow.reasons).toContain('finding meets the blocking policy');
    for (const failureMode of ['fail_closed', 'fail_open'] as const) {
      const check = mapWorkflowStateToCheck({ state: workflow.state, failureMode });
      expect(check.checkConclusion).toBe('failure');
      expect(check.reviewEvent).toBe('REQUEST_CHANGES');
      expect(check.blocking).toBe(true);
    }

    const missing = evaluateWorkflowConsensus(input(scenario.strategy, scenario.votes.slice(0, 4)));
    expect(missing).toMatchObject({
      outcome: 'unresolved',
      reproducedBlocker: true,
      missingPredecessors: ['e'],
      decision: { outcome: 'blocking', blocking: true },
    });
  });

  it('keeps a resolved finding separate from consensus and merge authority', () => {
    const resolvedFinding = { ...finding, status: 'resolved' as const };
    const result = evaluateWorkflowConsensus(
      input(
        'majority',
        [
          record('a', 'agree'),
          record('b', 'agree'),
          record('c', 'agree'),
          record('d', 'agree'),
          record('e', 'agree'),
        ],
        resolvedFinding,
      ),
    );

    expect(result).toMatchObject({
      outcome: 'accepted',
      reproducedBlocker: false,
      decision: { outcome: 'non_blocking', blocking: false },
    });
    const workflow = deriveWorkflowState({ decision: result.decision });
    const check = mapWorkflowStateToCheck({ state: workflow.state });
    expect(workflow.state).toBe('approved_with_notes');
    expect(check.checkConclusion).toBe('success');
    expect(check.reviewEvent).toBe('COMMENT');
  });
});
