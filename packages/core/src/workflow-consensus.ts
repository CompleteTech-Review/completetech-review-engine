import { z } from 'zod';
import { computeAgentDecision, type AgentDecision, type VoteSummary } from './decision.js';
import { FindingSchema } from './findings.js';
import { compareCodepoints } from './ordering.js';
import { BlockingPolicySchema } from './policy.js';
import { WorkflowNodeSchema } from './workflow-document.js';

const identity = z
  .string()
  .min(1)
  .refine((value) => value.trim() === value);
const rosterEntry = z.strictObject({ predecessorId: identity, agentId: identity });
const voteRecord = rosterEntry.extend({
  findingId: identity,
  vote: z.enum(['agree', 'disagree', 'abstain']),
});
const inputSchema = z.strictObject({
  node: WorkflowNodeSchema,
  roster: z.array(rosterEntry),
  finding: FindingSchema,
  votes: z.array(voteRecord),
  policy: BlockingPolicySchema.optional(),
});

export type WorkflowConsensusRosterEntry = z.infer<typeof rosterEntry>;
export type WorkflowConsensusVote = z.infer<typeof voteRecord>;
export type WorkflowConsensusInput = Omit<z.input<typeof inputSchema>, 'node'> & {
  node: Extract<z.input<typeof WorkflowNodeSchema>, { type: 'consensus' }>;
};
export interface WorkflowConsensusResult {
  findingId: string;
  outcome: 'accepted' | 'unresolved';
  counts: VoteSummary;
  votes: WorkflowConsensusVote[];
  missingPredecessors: string[];
  reproducedBlocker: boolean;
  decision: AgentDecision;
}

/** Evaluate one finding using a caller-authenticated roster and caller-validated vote identities. */
export function evaluateWorkflowConsensus(input: WorkflowConsensusInput): WorkflowConsensusResult {
  const { node, roster, finding, votes, policy } = inputSchema.parse(input);
  if (node.type !== 'consensus') throw new Error('Expected consensus node');
  const dependencies = new Set(node.dependsOn);
  if (
    dependencies.size < 2 ||
    dependencies.size !== node.dependsOn.length ||
    dependencies.has(node.id)
  ) {
    throw new Error('Invalid consensus predecessors');
  }
  const agents = new Set<string>();
  const expected = new Map<string, string>();
  for (const entry of roster) {
    if (
      !dependencies.has(entry.predecessorId) ||
      expected.has(entry.predecessorId) ||
      agents.has(entry.agentId)
    ) {
      throw new Error('Invalid consensus roster');
    }
    expected.set(entry.predecessorId, entry.agentId);
    agents.add(entry.agentId);
  }
  if (expected.size !== dependencies.size) throw new Error('Incomplete consensus roster');
  const seen = new Set<string>();
  for (const vote of votes) {
    if (
      expected.get(vote.predecessorId) !== vote.agentId ||
      vote.findingId !== finding.id ||
      seen.has(vote.predecessorId)
    ) {
      throw new Error('Invalid consensus vote');
    }
    seen.add(vote.predecessorId);
  }
  const sortedVotes = [...votes].sort((a, b) =>
    compareCodepoints(a.predecessorId, b.predecessorId),
  );
  const missingPredecessors = [...dependencies]
    .filter((id) => !seen.has(id))
    .sort(compareCodepoints);
  const counts: VoteSummary = { agree: 0, disagree: 0, abstain: 0, total: 0 };
  for (const vote of sortedVotes) {
    counts[vote.vote]++;
    counts.total++;
  }
  const enough =
    node.config.strategy === 'all'
      ? counts.agree === dependencies.size
      : counts.agree > dependencies.size / 2;
  const reproducedBlocker =
    (finding.status === 'open' || finding.status === 'regressed') &&
    finding.severity === 'blocker' &&
    (finding.evidenceLevel === 'test_reproduced' || finding.evidenceLevel === 'runtime_verified');
  const decision = computeAgentDecision({
    findings: [finding],
    votes: sortedVotes.map(({ predecessorId: _predecessorId, ...vote }) => vote),
    ...(policy === undefined ? {} : { policy }),
  });
  return {
    findingId: finding.id,
    outcome: missingPredecessors.length === 0 && enough ? 'accepted' : 'unresolved',
    counts,
    votes: sortedVotes,
    missingPredecessors,
    reproducedBlocker,
    decision,
  };
}
