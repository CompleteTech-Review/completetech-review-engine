import { z } from 'zod';
import { EVIDENCE_RANK } from './evidence.js';
import { FindingSchema, type EvidenceLevel } from './findings.js';

/** Ceilings are upper bounds, not evidence assignments or proof of execution. */
export const ARCH_GUARD_FINDING_MAX_EVIDENCE = Object.freeze({
  'dependency-violation': 'test_reproduced',
  'dependency-cycle': 'test_reproduced',
  'unnecessary-coupling': 'static_tool',
  'refactoring-recommendation': 'model_inferred',
} as const satisfies Record<string, EvidenceLevel>);

export const ArchGuardFindingSchema = FindingSchema.extend({
  agentId: z.literal('arch-guard'),
  architecture: z
    .object({
      type: z.enum([
        'dependency-violation',
        'dependency-cycle',
        'unnecessary-coupling',
        'refactoring-recommendation',
      ]),
      affectedComponents: z.array(z.string().trim().min(1)).min(1),
      recommendation: z.string().trim().min(1),
    })
    .strict(),
})
  .strict()
  .superRefine((finding, context) => {
    if (
      EVIDENCE_RANK[finding.evidenceLevel] >
      EVIDENCE_RANK[ARCH_GUARD_FINDING_MAX_EVIDENCE[finding.architecture.type]]
    ) {
      context.addIssue({
        code: 'custom',
        path: ['evidenceLevel'],
        message: 'Evidence exceeds the architecture finding type ceiling',
      });
    }
  });
export type ArchGuardFinding = z.infer<typeof ArchGuardFindingSchema>;
