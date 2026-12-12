import { z } from 'zod';
import { ChangedAreaClassificationSchema } from './routing-areas.js';
import { ROUTING_FLOOR_TABLE_V1 } from './routing-floor-table.js';
import {
  buildRoutingDecision,
  DEFAULT_SECURITY_REVIEWER_AGENT,
  MandatoryWhenSchema,
  RoutingContextSchema,
} from './routing.js';

const AgentKeySchema = z.string().min(1);
const RoutingFloorInputSchema = z.strictObject({
  classification: ChangedAreaClassificationSchema,
  context: RoutingContextSchema.omit({ changedPaths: true }),
  conditions: z.record(AgentKeySchema, MandatoryWhenSchema),
  policy: z.strictObject({
    mandatoryAgents: z.array(AgentKeySchema),
    securityReviewerAgent: AgentKeySchema.default(DEFAULT_SECURITY_REVIEWER_AGENT),
  }),
});

export type RoutingFloorInput = z.input<typeof RoutingFloorInputSchema>;

/** Union the v1 table, condition verdicts and effective policy requirements. */
export function evaluateRoutingFloor(input: RoutingFloorInput) {
  const { classification, context, conditions, policy } = RoutingFloorInputSchema.parse(input);
  const tableAgents = classification.areas.flatMap(({ area }) => ROUTING_FLOOR_TABLE_V1.rows[area]);
  const conditionDecision = buildRoutingDecision(
    conditions,
    { ...context, changedPaths: classification.files.map(({ path }) => path) },
    policy,
  );

  return {
    tableVersion: ROUTING_FLOOR_TABLE_V1.version,
    mandatoryAgents: [
      ...new Set([...tableAgents, ...conditionDecision.mandatoryAgents, ...policy.mandatoryAgents]),
    ].sort(),
  };
}
