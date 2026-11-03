import { z } from 'zod';
import { WorkflowStateSchema, type WorkflowState } from './workflow-state.js';

/**
 * How incomplete or failed work is treated when it is not a substantive finding.
 * `fail_closed` blocks; `fail_open` allows the check to pass; and
 * `fail_closed_for_mandatory` blocks only when a mandatory agent/tool is affected.
 * A substantive blocking finding, a dispute or an explicit human review is never
 * fail-opened: the failure mode only relaxes incomplete/failed work when no blocking
 * finding is present.
 */
export const ReviewFailureModeSchema = z.enum([
  'fail_closed',
  'fail_open',
  'fail_closed_for_mandatory',
]);
export type ReviewFailureMode = z.infer<typeof ReviewFailureModeSchema>;

export const EffectiveFailureModeSchema = z.enum(['fail_closed', 'fail_open']);
export type EffectiveFailureMode = z.infer<typeof EffectiveFailureModeSchema>;

export const ReviewEventSchema = z.enum(['APPROVE', 'COMMENT', 'REQUEST_CHANGES']);
export type ReviewEvent = z.infer<typeof ReviewEventSchema>;

export const CheckConclusionSchema = z.enum(['success', 'failure', 'neutral', 'action_required']);
export type CheckConclusion = z.infer<typeof CheckConclusionSchema>;

/**
 * The publisher's review-event policy. `comment_only` is the launch default: the
 * mapping still computes the ideal event, but APPROVE/REQUEST_CHANGES require an
 * explicit preview/test opt-in; ADR 0003 / #249 remains open. `state_driven` uses the
 * mapped event.
 */
export const ReviewEventPolicySchema = z.enum(['comment_only', 'state_driven']);
export type ReviewEventPolicy = z.infer<typeof ReviewEventPolicySchema>;

export const WorkflowStateMappingInputSchema = z
  .object({
    state: WorkflowStateSchema,
    failureMode: ReviewFailureModeSchema.default('fail_closed'),
    // Default to true so an omitted flag makes fail_closed_for_mandatory fail closed.
    mandatoryAgentAffected: z.boolean().default(true),
    // A substantive blocking finding keeps the check red even when the run is
    // incomplete or failed. Default false preserves the state-only mapping contract.
    blockingFindingPresent: z.boolean().default(false),
  })
  .strict();
export type WorkflowStateMappingInput = z.infer<typeof WorkflowStateMappingInputSchema>;

export const WorkflowStateMappingSchema = z.object({
  state: WorkflowStateSchema,
  requestedFailureMode: ReviewFailureModeSchema,
  effectiveFailureMode: EffectiveFailureModeSchema,
  checkConclusion: CheckConclusionSchema,
  reviewEvent: ReviewEventSchema,
  blocking: z.boolean(),
  requiresHuman: z.boolean(),
});
export type WorkflowStateMapping = z.infer<typeof WorkflowStateMappingSchema>;

function effectiveMode(
  failureMode: ReviewFailureMode,
  mandatoryAgentAffected: boolean,
): EffectiveFailureMode {
  if (failureMode === 'fail_closed') {
    return 'fail_closed';
  }
  if (failureMode === 'fail_open') {
    return 'fail_open';
  }
  return mandatoryAgentAffected ? 'fail_closed' : 'fail_open';
}

interface BaseMapping {
  readonly checkConclusion: CheckConclusion;
  readonly reviewEvent: ReviewEvent;
  readonly requiresHuman: boolean;
}

function baseMapping(state: WorkflowState): BaseMapping {
  switch (state) {
    case 'approved':
      return { checkConclusion: 'success', reviewEvent: 'APPROVE', requiresHuman: false };
    case 'approved_with_notes':
      return { checkConclusion: 'success', reviewEvent: 'COMMENT', requiresHuman: false };
    case 'changes_requested':
      return { checkConclusion: 'failure', reviewEvent: 'REQUEST_CHANGES', requiresHuman: false };
    case 'disputed':
      return { checkConclusion: 'action_required', reviewEvent: 'COMMENT', requiresHuman: true };
    case 'human_review':
      return { checkConclusion: 'action_required', reviewEvent: 'COMMENT', requiresHuman: true };
    case 'incomplete':
      return { checkConclusion: 'action_required', reviewEvent: 'COMMENT', requiresHuman: true };
    case 'failed':
      return { checkConclusion: 'failure', reviewEvent: 'COMMENT', requiresHuman: false };
  }
}

/**
 * Map a workflow state to the GitHub check conclusion and review event. The failure
 * mode only changes `incomplete` and `failed`; a substantive blocking finding, a
 * dispute or an explicit human review always remains blocking.
 */
export function mapWorkflowStateToCheck(input: unknown): WorkflowStateMapping {
  const parsed = WorkflowStateMappingInputSchema.parse(input);
  const resolvedMode = effectiveMode(parsed.failureMode, parsed.mandatoryAgentAffected);
  const base = baseMapping(parsed.state);

  const failOpenable =
    (parsed.state === 'incomplete' || parsed.state === 'failed') && !parsed.blockingFindingPresent;
  const checkConclusion =
    failOpenable && resolvedMode === 'fail_open' ? 'success' : base.checkConclusion;
  const reviewEvent = failOpenable && resolvedMode === 'fail_open' ? 'COMMENT' : base.reviewEvent;

  return WorkflowStateMappingSchema.parse({
    state: parsed.state,
    requestedFailureMode: parsed.failureMode,
    effectiveFailureMode: resolvedMode,
    checkConclusion,
    reviewEvent,
    blocking: checkConclusion !== 'success',
    requiresHuman: base.requiresHuman,
  });
}
