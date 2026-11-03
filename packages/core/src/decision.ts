import { z } from 'zod';
import { FindingSchema, SeveritySchema, type Finding } from './findings.js';
import { compareCodepoints } from './ordering.js';
import {
  BlockingPolicySchema,
  DEFAULT_BLOCKING_POLICY,
  evaluateBlocking,
  type BlockingPolicy,
} from './policy.js';

export const MandatoryToolStatusSchema = z.enum(['passed', 'failed', 'missing', 'skipped']);
export type MandatoryToolStatus = z.infer<typeof MandatoryToolStatusSchema>;

export const MandatoryToolSchema = z.object({
  tool: z.string().min(1),
  required: z.boolean().default(true),
  status: MandatoryToolStatusSchema,
  details: z.string().optional(),
});
export type MandatoryTool = z.infer<typeof MandatoryToolSchema>;
export type MandatoryToolInput = z.input<typeof MandatoryToolSchema>;

/**
 * A model assessment is an input to the decision, never the decision itself. Votes
 * are recorded and summarized for the dashboard and arbitration, but the policy
 * function below does not consult them when computing the outcome.
 */
export const ModelVoteSchema = z.object({
  agentId: z.string().min(1),
  findingId: z.string().min(1),
  vote: z.enum(['agree', 'disagree', 'abstain']),
  severity: SeveritySchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  rationale: z.string().min(1).optional(),
});
export type ModelVote = z.infer<typeof ModelVoteSchema>;

export const AgentDecisionInputSchema = z
  .object({
    findings: z.array(FindingSchema),
    mandatoryTools: z.array(MandatoryToolSchema).default([]),
    votes: z.array(ModelVoteSchema).default([]),
    policy: BlockingPolicySchema.optional(),
  })
  .strict();
export type AgentDecisionInput = z.infer<typeof AgentDecisionInputSchema>;

export const FindingDecisionSchema = z.object({
  findingId: z.string().min(1),
  blocking: z.boolean(),
  reason: z.string().min(1),
});
export type FindingDecision = z.infer<typeof FindingDecisionSchema>;

export const MandatoryToolDecisionSchema = z.object({
  tool: z.string().min(1),
  required: z.boolean(),
  status: MandatoryToolStatusSchema,
  satisfied: z.boolean(),
  blocking: z.boolean(),
  reason: z.string().min(1),
});
export type MandatoryToolDecision = z.infer<typeof MandatoryToolDecisionSchema>;

export const VoteSummarySchema = z.object({
  agree: z.number().int().nonnegative(),
  disagree: z.number().int().nonnegative(),
  abstain: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type VoteSummary = z.infer<typeof VoteSummarySchema>;

/**
 * A per-finding vote summary. This is an array rather than a record keyed by the
 * finding ID because finding IDs are caller-controlled: an object keyed by
 * `__proto__` or `constructor` would risk prototype pollution and `z.record` would
 * drop an own `__proto__` entry. Array entries keep the untrusted ID as data.
 */
export const FindingVoteSummarySchema = z.object({
  findingId: z.string().min(1),
  agree: z.number().int().nonnegative(),
  disagree: z.number().int().nonnegative(),
  abstain: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type FindingVoteSummary = z.infer<typeof FindingVoteSummarySchema>;

export const AgentDecisionSchema = z.object({
  outcome: z.enum(['blocking', 'non_blocking', 'incomplete']),
  blocking: z.boolean(),
  reasons: z.array(z.string().min(1)),
  findingEvaluations: z.array(FindingDecisionSchema),
  mandatoryTools: z.array(MandatoryToolDecisionSchema),
  voteSummary: VoteSummarySchema,
  voteSummaries: z.array(FindingVoteSummarySchema),
});
export type AgentDecision = z.infer<typeof AgentDecisionSchema>;

/**
 * Deterministic policy function for an agent decision.
 *
 * The outcome is derived from the findings under the blocking policy, required
 * mandatory-tool status and nothing else. A required tool that failed blocks; a
 * required tool that is missing or skipped makes the review incomplete (still a
 * non-mergeable state). Optional tools never block. Model votes are summarized but
 * do not participate in the outcome. When a blocking finding and a missing required
 * tool are both present, `blocking` takes precedence over `incomplete`.
 */
export function computeAgentDecision(input: unknown): AgentDecision {
  const parsed = AgentDecisionInputSchema.parse(input);
  const policy: BlockingPolicy = parsed.policy ?? DEFAULT_BLOCKING_POLICY;
  const findings = [...parsed.findings].sort((left, right) => compareCodepoints(left.id, right.id));
  const tools = [...parsed.mandatoryTools].sort((left, right) =>
    compareCodepoints(left.tool, right.tool),
  );
  const votes = [...parsed.votes].sort((left, right) =>
    compareCodepoints(`${left.agentId}:${left.findingId}`, `${right.agentId}:${right.findingId}`),
  );

  const findingEvaluations: FindingDecision[] = findings.map((finding: Finding) => ({
    findingId: finding.id,
    ...evaluateBlocking(finding, policy),
  }));
  const blockingFindings = findingEvaluations.filter((evaluation) => evaluation.blocking);

  const mandatoryTools: MandatoryToolDecision[] = tools.map((tool) => {
    const satisfied = tool.status === 'passed';
    const blocking = tool.required && !satisfied;
    const reason = tool.required
      ? satisfied
        ? `required tool ${tool.tool} passed`
        : `required tool ${tool.tool} is ${tool.status}`
      : satisfied
        ? `optional tool ${tool.tool} passed`
        : `optional tool ${tool.tool} is ${tool.status}`;
    return {
      tool: tool.tool,
      required: tool.required,
      status: tool.status,
      satisfied,
      blocking,
      reason,
    };
  });
  const failedRequired = mandatoryTools.filter((tool) => tool.required && tool.status === 'failed');
  const incompleteRequired = mandatoryTools.filter(
    (tool) => tool.required && (tool.status === 'missing' || tool.status === 'skipped'),
  );

  const outcome: AgentDecision['outcome'] =
    failedRequired.length > 0 || blockingFindings.length > 0
      ? 'blocking'
      : incompleteRequired.length > 0
        ? 'incomplete'
        : 'non_blocking';

  const reasons = [
    ...failedRequired.map((tool) => tool.reason),
    ...incompleteRequired.map((tool) => tool.reason),
    ...blockingFindings.map((evaluation) => evaluation.reason),
  ];

  const voteSummary = votes.reduce<VoteSummary>(
    (summary, vote) => {
      summary[vote.vote] += 1;
      summary.total += 1;
      return summary;
    },
    { agree: 0, disagree: 0, abstain: 0, total: 0 },
  );

  const findingIds = new Set(findings.map((finding) => finding.id));
  const voteSummariesByFinding = new Map<string, VoteSummary>();
  for (const vote of votes) {
    const summary = voteSummariesByFinding.get(vote.findingId) ?? {
      agree: 0,
      disagree: 0,
      abstain: 0,
      total: 0,
    };
    summary[vote.vote] += 1;
    summary.total += 1;
    voteSummariesByFinding.set(vote.findingId, summary);
  }

  // Only known findings are projected per finding; the global voteSummary still
  // counts every vote, including votes for an unknown finding ID.
  const voteSummaries = [...voteSummariesByFinding.entries()]
    .filter(([findingId]) => findingIds.has(findingId))
    .sort(([left], [right]) => compareCodepoints(left, right))
    .map(([findingId, summary]) => ({ findingId, ...summary }));

  return AgentDecisionSchema.parse({
    outcome,
    blocking: outcome !== 'non_blocking',
    reasons,
    findingEvaluations,
    mandatoryTools,
    voteSummary,
    voteSummaries,
  });
}
