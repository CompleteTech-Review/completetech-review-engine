import { z } from 'zod';
import { EVIDENCE_RANK } from './evidence.js';
import { FindingSchema, type EvidenceLevel } from './findings.js';

/** Ceilings constrain claims; independent evidence provenance is still required. */
export const PIPELINE_GUARD_EVIDENCE_CEILINGS = Object.freeze({
  'broken-workflow': 'static_tool',
  'unsafe-ci-pattern': 'static_tool',
  'nonreproducible-build': 'test_reproduced',
} as const satisfies Record<string, EvidenceLevel>);

export const PipelineGuardFindingSchema = FindingSchema.extend({
  agentId: z.literal('pipeline-guard'),
  findingType: z.enum(['broken-workflow', 'unsafe-ci-pattern', 'nonreproducible-build']),
})
  .strict()
  .superRefine((finding, ctx) => {
    if (
      EVIDENCE_RANK[finding.evidenceLevel] >
      EVIDENCE_RANK[PIPELINE_GUARD_EVIDENCE_CEILINGS[finding.findingType]]
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['evidenceLevel'],
        message: 'Evidence exceeds finding type ceiling',
      });
    }
  });
export type PipelineGuardFinding = z.infer<typeof PipelineGuardFindingSchema>;
