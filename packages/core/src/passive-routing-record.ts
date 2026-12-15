import { z } from 'zod';
import type { evaluateAdditiveRouter } from './additive-router.js';
import { RiskLevelSchema } from './routing.js';

const key = z.string().min(1);
/** A snapshot of a computed decision and only the metadata supplied by its caller. */
export const PassiveRoutingRecordSchema = z.strictObject({
  tableVersion: key,
  mandatoryAgents: z.array(key),
  selectedAgents: z.array(key),
  depth: z.int().nonnegative(),
  justification: z.string().trim().min(1).nullable(),
  risk: RiskLevelSchema.optional(),
  policy: z.string().min(1).optional(),
  tiers: z.record(key, key).optional(),
  fusionGroups: z.array(z.array(key)).optional(),
});
export type PassiveRoutingRecord = z.infer<typeof PassiveRoutingRecordSchema>;
type Metadata = Pick<PassiveRoutingRecord, 'risk' | 'policy' | 'tiers' | 'fusionGroups'>;

export function recordRoutingDecision(
  decision: ReturnType<typeof evaluateAdditiveRouter>,
  metadata: Metadata = {},
): PassiveRoutingRecord {
  return PassiveRoutingRecordSchema.parse({ ...metadata, ...decision });
}
