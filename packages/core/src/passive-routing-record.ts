import { z } from 'zod';
import type { evaluateAdditiveRouter } from './additive-router.js';
import { RiskLevelSchema } from './routing.js';
import { validateFusionIsolation } from './fusion-isolation.js';

const key = z.string().min(1);
/** A snapshot of a computed decision and only the metadata supplied by its caller. */
export const PassiveRoutingRecordSchema = z
  .strictObject({
    tableVersion: key,
    mandatoryAgents: z.array(key),
    selectedAgents: z.array(key),
    depth: z.int().nonnegative(),
    justification: z.string().trim().min(1).nullable(),
    risk: RiskLevelSchema.optional(),
    policy: z.string().min(1).optional(),
    tiers: z.record(key, key).optional(),
    fusionGroups: z.array(z.array(key)).optional(),
  })
  .superRefine((record, ctx) => {
    const selected = new Set(record.selectedAgents);
    if (selected.size !== record.selectedAgents.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['selectedAgents'],
        message: 'Selected agents must be unique',
      });
    }
    if (new Set(record.mandatoryAgents).size !== record.mandatoryAgents.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['mandatoryAgents'],
        message: 'Mandatory agents must be unique',
      });
    }
    if (record.mandatoryAgents.some((agent) => !selected.has(agent))) {
      ctx.addIssue({
        code: 'custom',
        path: ['mandatoryAgents'],
        message: 'Every mandatory agent must be selected',
      });
    }
    if (record.tiers && Object.keys(record.tiers).some((agent) => !selected.has(agent))) {
      ctx.addIssue({ code: 'custom', path: ['tiers'], message: 'Tiers require selected agents' });
    }
    const fused = new Set<string>();
    record.fusionGroups?.forEach((group, index) => {
      if (
        !validateFusionIsolation(group, record.mandatoryAgents).allowed ||
        group.some((agent) => !selected.has(agent) || fused.has(agent))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['fusionGroups', index],
          message: 'Invalid fusion group',
        });
      }
      group.forEach((agent) => fused.add(agent));
    });
  });
export type PassiveRoutingRecord = z.infer<typeof PassiveRoutingRecordSchema>;

/** Complete facts for a finalized decision, supplied by the trusted routing caller. */
export const CompleteRoutingRecordSchema = z
  .intersection(
    PassiveRoutingRecordSchema,
    z.object({
      risk: RiskLevelSchema,
      tiers: z.record(
        key,
        z.string().refine((value) => value.trim().length > 0),
      ),
      fusionGroups: z.array(z.array(key)),
      justification: z.string().trim().min(1),
    }),
  )
  .superRefine((record, ctx) => {
    if (record.selectedAgents.some((agent) => !Object.hasOwn(record.tiers, agent))) {
      ctx.addIssue({
        code: 'custom',
        path: ['tiers'],
        message: 'Every selected agent requires a tier',
      });
    }
  });
export type CompleteRoutingRecord = z.infer<typeof CompleteRoutingRecordSchema>;
type Metadata = Pick<PassiveRoutingRecord, 'risk' | 'policy' | 'tiers' | 'fusionGroups'>;

export function recordRoutingDecision(
  decision: ReturnType<typeof evaluateAdditiveRouter>,
  metadata: Metadata = {},
): PassiveRoutingRecord {
  return PassiveRoutingRecordSchema.parse({ ...metadata, ...decision });
}
