import { z } from 'zod';
import { AgentDecisionSchema } from './decision.js';
import { compareCodepoints } from './ordering.js';

/**
 * Product-level workflow outcome shown to the developer. These states are distinct
 * from the engine lifecycle in `review-run.ts` and from GitHub's check conclusion;
 * #384 maps them to the GitHub review event and conclusion.
 */
export const WorkflowStateSchema = z.enum([
  'approved',
  'approved_with_notes',
  'changes_requested',
  'disputed',
  'human_review',
  'incomplete',
  'failed',
]);
export type WorkflowState = z.infer<typeof WorkflowStateSchema>;

export const SpecialistResultStatusSchema = z.enum(['completed', 'failed', 'missing', 'skipped']);
export type SpecialistResultStatus = z.infer<typeof SpecialistResultStatusSchema>;

/**
 * A mandatory specialist result is required evidence for a complete review. A
 * required specialist that failed makes the run `failed`; one that is missing or
 * skipped makes it `incomplete`.
 */
export const SpecialistResultSchema = z.object({
  agentId: z.string().min(1),
  required: z.boolean().default(true),
  status: SpecialistResultStatusSchema,
  details: z.string().optional(),
});
export type SpecialistResult = z.infer<typeof SpecialistResultSchema>;
export type SpecialistResultInput = z.input<typeof SpecialistResultSchema>;

export const WorkflowStateInputSchema = z
  .object({
    decision: AgentDecisionSchema,
    specialists: z.array(SpecialistResultSchema).default([]),
    requiredSpecialists: z.array(z.string().min(1)).default([]),
    humanReviewRequested: z.boolean().default(false),
    hasNotes: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [index, specialist] of value.specialists.entries()) {
      if (seen.has(specialist.agentId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['specialists', index, 'agentId'],
          message: `duplicate specialist ${specialist.agentId}`,
        });
      }
      seen.add(specialist.agentId);
    }
  });
export type WorkflowStateInput = z.infer<typeof WorkflowStateInputSchema>;

export const SpecialistResultDecisionSchema = z.object({
  agentId: z.string().min(1),
  required: z.boolean(),
  status: SpecialistResultStatusSchema,
  satisfied: z.boolean(),
  blocking: z.boolean(),
  reason: z.string().min(1),
});
export type SpecialistResultDecision = z.infer<typeof SpecialistResultDecisionSchema>;

export const WorkflowStateDecisionSchema = z.object({
  state: WorkflowStateSchema,
  blocking: z.boolean(),
  requiresHuman: z.boolean(),
  reasons: z.array(z.string().min(1)),
  specialistResults: z.array(SpecialistResultDecisionSchema),
});
export type WorkflowStateDecision = z.infer<typeof WorkflowStateDecisionSchema>;

/**
 * Derive the product workflow state from the deterministic agent decision and the
 * mandatory specialist results. Precedence is fail-closed: failed required work,
 * incomplete required work, blocking findings, an explicit human-review request, a
 * dispute, advisory notes, then approval.
 */
export function deriveWorkflowState(input: unknown): WorkflowStateDecision {
  const parsed = WorkflowStateInputSchema.parse(input);
  const supplied = new Map(
    parsed.specialists.map((specialist) => [specialist.agentId, specialist]),
  );
  const required = new Set(parsed.requiredSpecialists);
  for (const specialist of parsed.specialists) {
    if (specialist.required) {
      required.add(specialist.agentId);
    }
  }

  const specialists: SpecialistResult[] = [];
  for (const agentId of required) {
    const existing = supplied.get(agentId);
    specialists.push(
      existing === undefined
        ? { agentId, required: true, status: 'missing' }
        : { ...existing, required: true },
    );
    supplied.delete(agentId);
  }
  specialists.push(...supplied.values());
  specialists.sort((left, right) => compareCodepoints(left.agentId, right.agentId));

  const specialistResults: SpecialistResultDecision[] = specialists.map((specialist) => {
    const satisfied = specialist.status === 'completed';
    const blocking = specialist.required && !satisfied;
    const reason = specialist.required
      ? satisfied
        ? `required specialist ${specialist.agentId} completed`
        : `required specialist ${specialist.agentId} is ${specialist.status}`
      : satisfied
        ? `optional specialist ${specialist.agentId} completed`
        : `optional specialist ${specialist.agentId} is ${specialist.status}`;
    return {
      agentId: specialist.agentId,
      required: specialist.required,
      status: specialist.status,
      satisfied,
      blocking,
      reason,
    };
  });

  const failedSpecialists = specialistResults.filter(
    (specialist) => specialist.required && specialist.status === 'failed',
  );
  const incompleteSpecialists = specialistResults.filter(
    (specialist) =>
      specialist.required && (specialist.status === 'missing' || specialist.status === 'skipped'),
  );
  const failedTools = parsed.decision.mandatoryTools.filter(
    (tool) => tool.required && tool.status === 'failed',
  );
  const incompleteTools = parsed.decision.mandatoryTools.filter(
    (tool) => tool.required && (tool.status === 'missing' || tool.status === 'skipped'),
  );
  const blockingFindings = parsed.decision.findingEvaluations.filter((finding) => finding.blocking);

  let state: WorkflowState;
  const reasons: string[] = [];

  if (failedSpecialists.length > 0) {
    state = 'failed';
    reasons.push(...failedSpecialists.map((specialist) => specialist.reason));
  } else if (incompleteSpecialists.length > 0) {
    state = 'incomplete';
    reasons.push(...incompleteSpecialists.map((specialist) => specialist.reason));
  } else if (failedTools.length > 0) {
    state = 'failed';
    reasons.push(...failedTools.map((tool) => tool.reason));
  } else if (incompleteTools.length > 0) {
    state = 'incomplete';
    reasons.push(...incompleteTools.map((tool) => tool.reason));
  } else if (parsed.decision.budget?.exhausted === true) {
    // A spend cap stopped required work: never approved, whatever was completed.
    state = 'incomplete';
    reasons.push(`budget exhausted: ${parsed.decision.budget.reasons.join(', ')}`);
  } else if (blockingFindings.length > 0) {
    state = 'changes_requested';
    reasons.push(...blockingFindings.map((finding) => finding.reason));
  } else if (parsed.humanReviewRequested) {
    state = 'human_review';
    reasons.push('human review requested');
  } else if (parsed.decision.voteSummary.disagree > 0) {
    state = 'disputed';
    reasons.push(`model votes disagree: ${parsed.decision.voteSummary.disagree}`);
  } else if (
    parsed.hasNotes ||
    parsed.decision.findingEvaluations.length > 0 ||
    parsed.decision.voteSummary.abstain > 0
  ) {
    state = 'approved_with_notes';
    reasons.push('advisory findings or abstentions recorded');
  } else {
    state = 'approved';
  }

  // Fail closed if the aggregate decision claims a non-approved outcome but no
  // specific signal explains it, rather than silently treating it as approved.
  if (
    (state === 'approved' || state === 'approved_with_notes') &&
    (parsed.decision.blocking || parsed.decision.outcome !== 'non_blocking')
  ) {
    state = 'incomplete';
    reasons.push('agent decision reported a non-approved outcome without a specific signal');
  }

  return WorkflowStateDecisionSchema.parse({
    state,
    blocking: state !== 'approved' && state !== 'approved_with_notes',
    requiresHuman: state === 'disputed' || state === 'human_review' || state === 'incomplete',
    reasons,
    specialistResults,
  });
}
