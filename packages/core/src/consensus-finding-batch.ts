import { z } from 'zod';
import { FindingSchema } from './findings.js';
import { BlockingPolicySchema } from './policy.js';
import { evaluateWorkflowConsensus } from './workflow-consensus.js';
import type { WorkflowConsensusResult } from './workflow-consensus.js';
import { WorkflowNodeSchema } from './workflow-document.js';

export const MAX_CONSENSUS_BATCH_FINDINGS = 500;
export const MAX_CONSENSUS_BATCH_VOTES = 50_000;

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
  roster: z.array(rosterEntry).max(128),
  findings: z.array(FindingSchema).min(1).max(MAX_CONSENSUS_BATCH_FINDINGS),
  votes: z.array(voteRecord).max(MAX_CONSENSUS_BATCH_VOTES),
  policy: BlockingPolicySchema.optional(),
});

export type WorkflowConsensusBatchInput = Omit<z.input<typeof inputSchema>, 'node'> & {
  node: Extract<z.input<typeof WorkflowNodeSchema>, { type: 'consensus' }>;
};
export type WorkflowConsensusBatchResult = WorkflowConsensusResult[];

/** Evaluate a bounded stream of votes against one authenticated consensus roster. */
export function evaluateWorkflowConsensusBatch(
  input: WorkflowConsensusBatchInput,
): WorkflowConsensusBatchResult {
  const { node, roster, findings, votes, policy } = inputSchema.parse(input);
  if (node.type !== 'consensus') throw new Error('Expected consensus node');

  const findingsById = new Map<string, (typeof findings)[number]>();
  for (const finding of findings) {
    if (findingsById.has(finding.id)) throw new Error('Duplicate consensus finding');
    findingsById.set(finding.id, finding);
  }

  // Validate node and roster semantics even when ballots are absent.
  evaluateWorkflowConsensus({
    node,
    roster,
    finding: findings[0]!,
    votes: [],
    ...(policy === undefined ? {} : { policy }),
  });

  const expectedAgent = new Map(
    roster.map(({ predecessorId, agentId }) => [predecessorId, agentId]),
  );
  const votesByFinding = new Map<string, typeof votes>();
  const seenAssignments = new Map<string, Set<string>>();
  for (const vote of votes) {
    if (!findingsById.has(vote.findingId)) throw new Error('Unknown consensus finding');
    if (expectedAgent.get(vote.predecessorId) !== vote.agentId) {
      throw new Error('Invalid consensus vote assignment');
    }
    const findingAssignments = seenAssignments.get(vote.findingId) ?? new Set<string>();
    if (findingAssignments.has(vote.predecessorId)) throw new Error('Duplicate consensus vote');
    findingAssignments.add(vote.predecessorId);
    seenAssignments.set(vote.findingId, findingAssignments);
    const partition = votesByFinding.get(vote.findingId) ?? [];
    partition.push(vote);
    votesByFinding.set(vote.findingId, partition);
  }

  // The per-finding evaluator checks each predecessor/agent assignment before results escape.
  return findings.map((finding) =>
    evaluateWorkflowConsensus({
      node,
      roster,
      finding,
      votes: votesByFinding.get(finding.id) ?? [],
      ...(policy === undefined ? {} : { policy }),
    }),
  );
}
