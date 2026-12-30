import {
  evaluateWorkflowConsensus,
  type BlockingPolicy,
  type Finding,
  type WorkflowConsensusRosterEntry,
  type WorkflowConsensusResult,
  type WorkflowConsensusVote,
  type WorkflowNode,
} from '@ctr/core';

type ConsensusNode = Extract<WorkflowNode, { type: 'consensus' }>;
type VoteChoice = 'agree' | 'disagree' | 'abstain';

export interface ConsensusNodeHandlerInput {
  /** Authenticated mapping of every direct predecessor to its distinct voting agent. */
  roster: readonly WorkflowConsensusRosterEntry[];
  finding: Finding;
  policy: BlockingPolicy;
}

export interface ConsensusVoteOutput {
  agentId: string;
  findingId: string;
  vote: VoteChoice;
}

/** Bind direct predecessor outputs to the caller-authenticated roster and evaluate the pinned gate. */
export function createConsensusNodeHandler(input: ConsensusNodeHandlerInput) {
  return ({
    node,
    dependencies,
  }: {
    node: ConsensusNode;
    dependencies: Readonly<Record<string, unknown>>;
  }): WorkflowConsensusResult => {
    const votes: WorkflowConsensusVote[] = [];
    for (const entry of input.roster) {
      if (!Object.hasOwn(dependencies, entry.predecessorId)) {
        throw new Error('Missing consensus predecessor output');
      }
      const output = dependencies[entry.predecessorId];
      if (output === undefined) continue;
      if (typeof output !== 'object' || output === null || Array.isArray(output)) {
        throw new Error('Malformed consensus vote output');
      }
      const vote = output as Record<string, unknown>;
      if (
        vote.agentId !== entry.agentId ||
        vote.findingId !== input.finding.id ||
        (vote.vote !== 'agree' && vote.vote !== 'disagree' && vote.vote !== 'abstain')
      ) {
        throw new Error('Consensus vote identity mismatch');
      }
      const choice = vote.vote as VoteChoice;
      votes.push({
        predecessorId: entry.predecessorId,
        agentId: entry.agentId,
        findingId: input.finding.id,
        vote: choice,
      });
    }
    return evaluateWorkflowConsensus({
      node,
      roster: [...input.roster],
      finding: input.finding,
      votes,
      policy: input.policy,
    });
  };
}
