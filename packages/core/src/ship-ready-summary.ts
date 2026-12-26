import { z } from 'zod';
import { AgentDecisionSchema } from './decision.js';
import { sanitizePublishedText } from './sanitize.js';
import {
  SpecialistResultStatusSchema,
  WorkflowStateDecisionSchema,
  WorkflowStateSchema,
} from './workflow-state.js';

/** A presentation of already computed policy results, never a policy input. */
export const ShipReadySummarySchema = z
  .object({
    state: WorkflowStateSchema,
    blocking: z.boolean(),
    requiresHuman: z.boolean(),
    narrative: z.string(),
    blockers: z.array(z.string()),
    incomplete: z.array(z.string()),
    coverage: z.array(
      z
        .object({
          specialist: z.string(),
          required: z.boolean(),
          status: SpecialistResultStatusSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type ShipReadySummary = z.infer<typeof ShipReadySummarySchema>;

const InputSchema = z
  .object({ decision: AgentDecisionSchema, workflow: WorkflowStateDecisionSchema })
  .strict();
const safe = (text: string): string => sanitizePublishedText(text, { singleLine: true });

export function createShipReadySummary(input: unknown): ShipReadySummary {
  const { decision, workflow } = InputSchema.parse(input);
  const budget = decision.budget?.exhausted
    ? [safe(`Budget exhausted: ${decision.budget.reasons.join(', ')}`)]
    : [];
  const blockers = [
    ...budget,
    ...decision.findingEvaluations
      .filter((item) => item.blocking)
      .map((item) => safe(`Finding ${item.findingId}: ${item.reason}`)),
    ...decision.mandatoryTools.filter((item) => item.blocking).map((item) => safe(item.reason)),
    ...workflow.specialistResults.filter((item) => item.blocking).map((item) => safe(item.reason)),
  ];
  const incomplete = [
    ...decision.mandatoryTools
      .filter((item) => item.status !== 'passed')
      .map((item) => safe(item.reason)),
    ...workflow.specialistResults
      .filter((item) => item.status !== 'completed')
      .map((item) => safe(item.reason)),
    ...budget,
  ];
  return ShipReadySummarySchema.parse({
    state: workflow.state,
    blocking: workflow.blocking,
    requiresHuman: workflow.requiresHuman,
    narrative: `Workflow state: ${workflow.state}. ${workflow.reasons.map(safe).join('; ') || 'No additional policy reasons recorded.'}`,
    blockers,
    incomplete,
    coverage: workflow.specialistResults.map((item) => ({
      specialist: safe(item.agentId),
      required: item.required,
      status: item.status,
    })),
  });
}
