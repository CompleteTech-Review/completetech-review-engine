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
  // Pin detached constructor inputs so later caller mutations cannot change a dispatch.
  const roster = structuredClone([...input.roster]);
  const finding = structuredClone(input.finding);
  const policy = structuredClone(input.policy);
  return ({
    node,
    dependencies,
  }: {
    node: ConsensusNode;
    dependencies: Readonly<Record<string, unknown>>;
  }): WorkflowConsensusResult => {
    const votes: WorkflowConsensusVote[] = [];
    for (const entry of roster) {
      if (!Object.hasOwn(dependencies, entry.predecessorId)) {
        throw new Error('Missing consensus predecessor output');
      }
      const output = dependencies[entry.predecessorId];
      if (output === undefined) continue;
      if (typeof output !== 'object' || output === null || Array.isArray(output)) {
        throw new Error('Malformed consensus vote output');
      }
      const vote = output as Record<string, unknown>;
      const agentId = vote.agentId;
      const findingId = vote.findingId;
      const rawChoice = vote.vote;
      if (
        agentId !== entry.agentId ||
        findingId !== finding.id ||
        (rawChoice !== 'agree' && rawChoice !== 'disagree' && rawChoice !== 'abstain')
      ) {
        throw new Error('Consensus vote identity mismatch');
      }
      const choice = rawChoice as VoteChoice;
      votes.push({
        predecessorId: entry.predecessorId,
        agentId: entry.agentId,
        findingId,
        vote: choice,
      });
    }
    return evaluateWorkflowConsensus({
      node,
      roster,
      finding,
      votes,
      policy,
    });
  };
}
