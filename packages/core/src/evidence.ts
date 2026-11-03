import { z } from 'zod';
import {
  EvidenceLevelSchema,
  EvidenceSourceSchema,
  assignEvidenceLevel,
  type EvidenceLevel,
  type EvidenceSource,
} from './findings.js';

/**
 * The execution tier that produced the evidence. Tier 0 is the platform baseline,
 * Tier 1 is a customer CI adapter and Tier 2 is a preview environment or a specialist
 * tool. The source determines the level; the caller records the tier it ran in.
 */
export const EvidenceTierSchema = z.number().int().min(0).max(2);
export type EvidenceTier = z.infer<typeof EvidenceTierSchema>;

/**
 * Ordering of evidence levels from weakest to strongest. This is the single rank
 * table used by merge blocking, policy tightening and the publisher's display
 * threshold, so the three call sites cannot drift apart.
 */
export const EVIDENCE_RANK: Readonly<Record<EvidenceLevel, number>> = Object.freeze({
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
});

export interface EvidenceAssignmentRule {
  readonly source: EvidenceSource;
  readonly evidenceLevel: EvidenceLevel;
  readonly mayBlockByDefault: boolean;
}

/**
 * The single source-to-level table. Every evidence source maps to exactly one level;
 * only model judgement is advisory under the default policy.
 */
export const EVIDENCE_ASSIGNMENT_RULES: readonly EvidenceAssignmentRule[] = Object.freeze([
  { source: 'model', evidenceLevel: 'model_inferred', mayBlockByDefault: false },
  { source: 'static_tool', evidenceLevel: 'static_tool', mayBlockByDefault: true },
  { source: 'test', evidenceLevel: 'test_reproduced', mayBlockByDefault: true },
  { source: 'runtime', evidenceLevel: 'runtime_verified', mayBlockByDefault: true },
]);

/**
 * A persisted evidence record. The level must match the source rule so a model
 * judgement cannot be stored as executable evidence (or the reverse).
 */
export const EvidenceRecordSchema = z
  .object({
    source: EvidenceSourceSchema,
    evidenceLevel: EvidenceLevelSchema,
    tier: EvidenceTierSchema,
    summary: z.string().min(1).max(2000),
    details: z.record(z.string(), z.unknown()).default({}),
  })
  .superRefine((value, ctx) => {
    const assigned = assignEvidenceLevel(value.source);
    if (value.evidenceLevel !== assigned) {
      ctx.addIssue({
        code: 'custom',
        path: ['evidenceLevel'],
        message: `source ${value.source} must be recorded as ${assigned}`,
      });
    }
  });
export type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>;

export function evidenceSourceRule(source: unknown): EvidenceAssignmentRule {
  const parsed = EvidenceSourceSchema.parse(source);
  const rule = EVIDENCE_ASSIGNMENT_RULES.find((candidate) => candidate.source === parsed);
  if (rule === undefined) {
    throw new Error(`no evidence assignment rule for ${parsed}`);
  }
  return rule;
}

/** Whether a level clears the default blocking floor (`static_tool`). */
export function evidenceLevelMayBlockByDefault(level: unknown): boolean {
  return EvidenceLevelSchema.parse(level) !== 'model_inferred';
}
