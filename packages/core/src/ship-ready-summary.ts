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
const toolReason = (item: z.infer<typeof AgentDecisionSchema>['mandatoryTools'][number]): string =>
  `${item.status} ${item.required ? 'required' : 'optional'} tool: ${safe(item.tool)}`;
const specialistReason = (
  item: z.infer<typeof WorkflowStateDecisionSchema>['specialistResults'][number],
): string =>
  `${item.status} ${item.required ? 'required' : 'optional'} specialist: ${safe(item.agentId)}`;

export function createShipReadySummary(input: unknown): ShipReadySummary {
  const { decision, workflow } = InputSchema.parse(input);
  // Match the same precedence as deriveWorkflowState when rendering its selected reasons.
  const specialistGroups = [
    workflow.specialistResults.filter((item) => item.required && item.status === 'failed'),
    workflow.specialistResults.filter(
      (item) => item.required && (item.status === 'missing' || item.status === 'skipped'),
    ),
  ];
  const toolGroups = [
    decision.mandatoryTools.filter((item) => item.required && item.status === 'failed'),
    decision.mandatoryTools.filter(
      (item) => item.required && (item.status === 'missing' || item.status === 'skipped'),
    ),
  ];
  const selectedSpecialists = specialistGroups.find((group) => group.length > 0) ?? [];
  const selectedTools =
    selectedSpecialists.length === 0 ? (toolGroups.find((group) => group.length > 0) ?? []) : [];
  const narrativeReasons = workflow.reasons.map((reason) => {
    const specialist = selectedSpecialists.find((item) => item.reason === reason);
    if (specialist !== undefined) return specialistReason(specialist);
    const tool = selectedTools.find((item) => item.reason === reason);
    return tool === undefined ? safe(reason) : toolReason(tool);
  });
  const budget = decision.budget?.exhausted
    ? [safe(`Budget exhausted: ${decision.budget.reasons.join(', ')}`)]
    : [];
  const blockers = [
    ...budget,
    ...decision.findingEvaluations
      .filter((item) => item.blocking)
      .map((item) => `${safe(item.reason)}: ${safe(item.findingId)}`),
    ...decision.mandatoryTools.filter((item) => item.blocking).map(toolReason),
    ...workflow.specialistResults.filter((item) => item.blocking).map(specialistReason),
  ];
  const incomplete = [
    ...decision.mandatoryTools.filter((item) => item.status !== 'passed').map(toolReason),
    ...workflow.specialistResults
      .filter((item) => item.status !== 'completed')
      .map(specialistReason),
    ...budget,
  ];
  return ShipReadySummarySchema.parse({
    state: workflow.state,
    blocking: workflow.blocking,
    requiresHuman: workflow.requiresHuman,
    narrative: `Workflow state: ${workflow.state}. ${narrativeReasons.join('; ') || 'No additional policy reasons recorded.'}`,
    blockers,
    incomplete,
    coverage: workflow.specialistResults.map((item) => ({
      specialist: safe(item.agentId),
      required: item.required,
      status: item.status,
    })),
  });
}
