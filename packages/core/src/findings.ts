import { z } from 'zod';

/**
 * How strongly a finding is supported. The four levels are assigned by source:
 * a model turn, a static tool, a reproduced test, or a runtime check.
 *
 * Only `static_tool`, `test_reproduced` and `runtime_verified` may block under the
 * default policy; `model_inferred` is advisory.
 */
export const EvidenceLevelSchema = z.enum([
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
]);
export type EvidenceLevel = z.infer<typeof EvidenceLevelSchema>;

export const EvidenceSourceSchema = z.enum(['model', 'static_tool', 'test', 'runtime']);
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

export function assignEvidenceLevel(source: unknown): EvidenceLevel {
  const parsed = EvidenceSourceSchema.parse(source);
  switch (parsed) {
    case 'model':
      return 'model_inferred';
    case 'static_tool':
      return 'static_tool';
    case 'test':
      return 'test_reproduced';
    case 'runtime':
      return 'runtime_verified';
  }
}

export const SeveritySchema = z.enum(['blocker', 'high', 'medium', 'low', 'info']);
export type Severity = z.infer<typeof SeveritySchema>;

export const FindingStatusSchema = z.enum([
  'open',
  'resolved',
  'dismissed',
  'superseded',
  'regressed',
]);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;

export const FindingSchema = z.object({
  id: z.string().min(1),
  fingerprint: z.string().min(1),
  agentId: z.string().min(1),
  title: z.string().min(1).max(200),
  body: z.string().min(1),
  severity: SeveritySchema,
  evidenceLevel: EvidenceLevelSchema,
  confidence: z.number().min(0).max(1),
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  status: FindingStatusSchema.default('open'),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
export type Finding = z.infer<typeof FindingSchema>;
