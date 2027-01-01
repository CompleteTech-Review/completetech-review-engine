import { describe, expect, it } from 'vitest';
import {
  deriveWorkflowState,
  evaluateWorkflowConsensus,
  mapWorkflowStateToCheck,
  type Finding,
  type ReviewFailureMode,
  type VoteSummary,
  type WorkflowConsensusInput,
} from '../src/index.js';

type ConsensusStrategy = 'all' | 'majority';
type VoteSlot = 'agree' | 'disagree' | 'abstain' | 'missing';

const STRATEGIES: readonly ConsensusStrategy[] = ['all', 'majority'];
const ROSTER_SIZES = [2, 3, 4] as const;
const VOTE_SLOTS: readonly VoteSlot[] = ['agree', 'disagree', 'abstain', 'missing'];
const FAILURE_MODES: readonly ReviewFailureMode[] = [
  'fail_closed',
  'fail_open',
  'fail_closed_for_mandatory',
];
const PREDECESSOR_IDS = ['pred-a', 'pred-b', 'pred-c', 'pred-d'] as const;

interface FindingScenario {
  readonly name: string;
  readonly finding: Finding;
  readonly expectedReproducedBlocker: boolean;
  readonly expectedDecisionBlocking: boolean;
}

const baseFinding: Omit<Finding, 'status' | 'evidenceLevel'> = {
  id: 'finding-grid-1',
  fingerprint: 'fp-grid-1',
  agentId: 'producer',
  title: 'Reproduced blocker finding',
  body: 'Deterministic policy grid finding evidence.',
  severity: 'blocker',
  confidence: 0.95,
  file: 'packages/core/src/example.ts',
  headSha: 'a'.repeat(40),
};

const SCENARIOS: readonly FindingScenario[] = [
  {
    name: 'open-test-reproduced-blocker',
    finding: { ...baseFinding, status: 'open', evidenceLevel: 'test_reproduced' },
    expectedReproducedBlocker: true,
    expectedDecisionBlocking: true,
  },
  {
    name: 'open-runtime-verified-blocker',
    finding: { ...baseFinding, status: 'open', evidenceLevel: 'runtime_verified' },
    expectedReproducedBlocker: true,
    expectedDecisionBlocking: true,
  },
  {
    name: 'regressed-test-reproduced-blocker',
    finding: { ...baseFinding, status: 'regressed', evidenceLevel: 'test_reproduced' },
    expectedReproducedBlocker: true,
    expectedDecisionBlocking: true,
  },
  {
    name: 'regressed-runtime-verified-blocker',
    finding: { ...baseFinding, status: 'regressed', evidenceLevel: 'runtime_verified' },
    expectedReproducedBlocker: true,
    expectedDecisionBlocking: true,
  },
  {
    name: 'nonblocking-resolved-control',
    finding: { ...baseFinding, status: 'resolved', evidenceLevel: 'test_reproduced' },
    expectedReproducedBlocker: false,
    expectedDecisionBlocking: false,
  },
];

interface OracleExpectation {
  readonly counts: VoteSummary;
  readonly missingPredecessors: string[];
  readonly presentPredecessors: string[];
  readonly outcome: 'accepted' | 'unresolved';
}

function enumeratePatterns(length: number): VoteSlot[][] {
  let patterns: VoteSlot[][] = [[]];
  for (let index = 0; index < length; index++) {
    const next: VoteSlot[][] = [];
    for (const prefix of patterns) {
      for (const slot of VOTE_SLOTS) {
        next.push([...prefix, slot]);
      }
    }
    patterns = next;
  }
  return patterns;
}

/**
 * Independent full-roster oracle derived directly from the documented
 * `all` (unanimity) and `majority` (strictly more than half of full roster) rules.
 */
function oracleExpectation(
  strategy: ConsensusStrategy,
  predecessorIds: readonly string[],
  pattern: readonly VoteSlot[],
): OracleExpectation {
  const counts: VoteSummary = { agree: 0, disagree: 0, abstain: 0, total: 0 };
  const missingPredecessors: string[] = [];
  const presentPredecessors: string[] = [];

  for (let index = 0; index < predecessorIds.length; index++) {
    const predecessorId = predecessorIds[index]!;
    const slot = pattern[index]!;
    if (slot === 'missing') {
      missingPredecessors.push(predecessorId);
    } else {
      presentPredecessors.push(predecessorId);
      counts[slot] += 1;
      counts.total += 1;
    }
  }

  const complete = missingPredecessors.length === 0;
  const thresholdMet =
    strategy === 'all'
      ? counts.agree === predecessorIds.length
      : counts.agree * 2 > predecessorIds.length;

  return {
    counts,
    missingPredecessors,
    presentPredecessors,
    outcome: complete && thresholdMet ? 'accepted' : 'unresolved',
  };
}

function formatCaseLabel(
  strategy: ConsensusStrategy,
  rosterSize: number,
  scenarioName: string,
  pattern: readonly VoteSlot[],
): string {
  return `strategy=${strategy} roster=${rosterSize} scenario=${scenarioName} votes=${pattern.join(',')}`;
}

describe('workflow consensus exhaustive small-roster policy grid', () => {
  it('enumerates the exact bounded 2-through-4 predecessor vote space', () => {
    const countsByRoster = ROSTER_SIZES.map((size) => enumeratePatterns(size).length);
    expect(countsByRoster).toEqual([16, 64, 256]);
    expect(countsByRoster.reduce((sum, count) => sum + count, 0)).toBe(336);
  });

  it('matches the independent full-roster oracle across all strategies, rosters, and vote patterns', () => {
    const control = SCENARIOS.find((scenario) => scenario.name === 'nonblocking-resolved-control')!;
    let evaluated = 0;

    for (const strategy of STRATEGIES) {
      for (const rosterSize of ROSTER_SIZES) {
        const predecessorIds = PREDECESSOR_IDS.slice(0, rosterSize);
        const roster = predecessorIds.map((predecessorId) => ({
          predecessorId,
          agentId: `agent-${predecessorId}`,
        }));
        const node: WorkflowConsensusInput['node'] = {
          id: 'consensus-gate',
          type: 'consensus',
          dependsOn: [...predecessorIds],
          config: { strategy },
        };

        for (const pattern of enumeratePatterns(rosterSize)) {
          const label = formatCaseLabel(strategy, rosterSize, control.name, pattern);
          const oracle = oracleExpectation(strategy, predecessorIds, pattern);
          const votes: WorkflowConsensusInput['votes'] = [];
          for (let index = 0; index < rosterSize; index++) {
            const slot = pattern[index]!;
            if (slot !== 'missing') {
              const predecessorId = predecessorIds[index]!;
              votes.push({
                predecessorId,
                agentId: `agent-${predecessorId}`,
                findingId: control.finding.id,
                vote: slot,
              });
            }
          }

          const result = evaluateWorkflowConsensus({
            node,
            roster,
            finding: control.finding,
            votes,
          });

          expect(result.findingId, label).toBe(control.finding.id);
          expect(result.counts, label).toEqual(oracle.counts);
          expect(result.missingPredecessors, label).toEqual(oracle.missingPredecessors);
          expect(
            result.votes.map((vote) => vote.predecessorId),
            label,
          ).toEqual(oracle.presentPredecessors);
          expect(result.outcome, label).toBe(oracle.outcome);
          expect(result.reproducedBlocker, label).toBe(false);
          expect(result.decision.outcome, label).toBe('non_blocking');
          expect(result.decision.blocking, label).toBe(false);
          expect(result.decision.voteSummary, label).toEqual(oracle.counts);
          evaluated += 1;
        }
      }
    }

    expect(evaluated).toBe(672);
  });

  it('never allows any vote pattern to clear open or regressed reproduced blockers through workflow state and check mapping', () => {
    const blockerScenarios = SCENARIOS.filter((scenario) => scenario.expectedDecisionBlocking);
    let evaluated = 0;

    for (const scenario of blockerScenarios) {
      for (const strategy of STRATEGIES) {
        for (const rosterSize of ROSTER_SIZES) {
          const predecessorIds = PREDECESSOR_IDS.slice(0, rosterSize);
          const roster = predecessorIds.map((predecessorId) => ({
            predecessorId,
            agentId: `agent-${predecessorId}`,
          }));
          const node: WorkflowConsensusInput['node'] = {
            id: 'consensus-gate',
            type: 'consensus',
            dependsOn: [...predecessorIds],
            config: { strategy },
          };

          for (const pattern of enumeratePatterns(rosterSize)) {
            const label = formatCaseLabel(strategy, rosterSize, scenario.name, pattern);
            const oracle = oracleExpectation(strategy, predecessorIds, pattern);
            const votes: WorkflowConsensusInput['votes'] = [];
            for (let index = 0; index < rosterSize; index++) {
              const slot = pattern[index]!;
              if (slot !== 'missing') {
                const predecessorId = predecessorIds[index]!;
                votes.push({
                  predecessorId,
                  agentId: `agent-${predecessorId}`,
                  findingId: scenario.finding.id,
                  vote: slot,
                });
              }
            }

            const result = evaluateWorkflowConsensus({
              node,
              roster,
              finding: scenario.finding,
              votes,
            });

            expect(result.counts, label).toEqual(oracle.counts);
            expect(result.missingPredecessors, label).toEqual(oracle.missingPredecessors);
            expect(result.outcome, label).toBe(oracle.outcome);
            expect(result.reproducedBlocker, label).toBe(true);
            expect(result.decision.outcome, label).toBe('blocking');
            expect(result.decision.blocking, label).toBe(true);

            const workflowState = deriveWorkflowState({ decision: result.decision });
            expect(workflowState.state, label).toBe('changes_requested');
            expect(workflowState.blocking, label).toBe(true);

            for (const failureMode of FAILURE_MODES) {
              for (const mandatoryAgentAffected of [true, false]) {
                const modeLabel = `${label} failureMode=${failureMode} mandatory=${mandatoryAgentAffected}`;
                const mapped = mapWorkflowStateToCheck({
                  state: workflowState.state,
                  failureMode,
                  mandatoryAgentAffected,
                  blockingFindingPresent: result.decision.blocking,
                });
                expect(mapped.checkConclusion, modeLabel).toBe('failure');
                expect(mapped.reviewEvent, modeLabel).toBe('REQUEST_CHANGES');
                expect(mapped.blocking, modeLabel).toBe(true);
              }
            }

            evaluated += 1;
          }
        }
      }
    }

    expect(evaluated).toBe(blockerScenarios.length * 672);
  });

  it('carries the nonblocking control through disputed and approved_with_notes workflow states and check mapping', () => {
    const control = SCENARIOS.find((scenario) => scenario.name === 'nonblocking-resolved-control')!;
    let disputedCount = 0;
    let approvedWithNotesCount = 0;

    for (const strategy of STRATEGIES) {
      for (const rosterSize of ROSTER_SIZES) {
        const predecessorIds = PREDECESSOR_IDS.slice(0, rosterSize);
        const roster = predecessorIds.map((predecessorId) => ({
          predecessorId,
          agentId: `agent-${predecessorId}`,
        }));
        const node: WorkflowConsensusInput['node'] = {
          id: 'consensus-gate',
          type: 'consensus',
          dependsOn: [...predecessorIds],
          config: { strategy },
        };

        for (const pattern of enumeratePatterns(rosterSize)) {
          const label = formatCaseLabel(strategy, rosterSize, control.name, pattern);
          const oracle = oracleExpectation(strategy, predecessorIds, pattern);
          const votes: WorkflowConsensusInput['votes'] = [];
          for (let index = 0; index < rosterSize; index++) {
            const slot = pattern[index]!;
            if (slot !== 'missing') {
              const predecessorId = predecessorIds[index]!;
              votes.push({
                predecessorId,
                agentId: `agent-${predecessorId}`,
                findingId: control.finding.id,
                vote: slot,
              });
            }
          }

          const result = evaluateWorkflowConsensus({
            node,
            roster,
            finding: control.finding,
            votes,
          });
          const workflowState = deriveWorkflowState({ decision: result.decision });

          if (oracle.counts.disagree > 0) {
            expect(workflowState.state, label).toBe('disputed');
            expect(workflowState.blocking, label).toBe(true);
            expect(workflowState.requiresHuman, label).toBe(true);
            for (const failureMode of FAILURE_MODES) {
              const modeLabel = `${label} failureMode=${failureMode}`;
              const mapped = mapWorkflowStateToCheck({
                state: workflowState.state,
                failureMode,
                mandatoryAgentAffected: true,
                blockingFindingPresent: false,
              });
              expect(mapped.checkConclusion, modeLabel).toBe('action_required');
              expect(mapped.reviewEvent, modeLabel).toBe('COMMENT');
              expect(mapped.blocking, modeLabel).toBe(true);
              expect(mapped.requiresHuman, modeLabel).toBe(true);
            }
            disputedCount += 1;
          } else {
            expect(workflowState.state, label).toBe('approved_with_notes');
            expect(workflowState.blocking, label).toBe(false);
            expect(workflowState.requiresHuman, label).toBe(false);
            for (const failureMode of FAILURE_MODES) {
              const modeLabel = `${label} failureMode=${failureMode}`;
              const mapped = mapWorkflowStateToCheck({
                state: workflowState.state,
                failureMode,
                mandatoryAgentAffected: true,
                blockingFindingPresent: false,
              });
              expect(mapped.checkConclusion, modeLabel).toBe('success');
              expect(mapped.reviewEvent, modeLabel).toBe('COMMENT');
              expect(mapped.blocking, modeLabel).toBe(false);
              expect(mapped.requiresHuman, modeLabel).toBe(false);
            }
            approvedWithNotesCount += 1;
          }
        }
      }
    }

    expect(disputedCount).toBeGreaterThan(0);
    expect(approvedWithNotesCount).toBeGreaterThan(0);
    expect(disputedCount + approvedWithNotesCount).toBe(672);
  });
});
