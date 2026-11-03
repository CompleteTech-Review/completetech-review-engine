import { z } from 'zod';

/**
 * How strongly a finding is supported.
 *
 * `tool_verified` and `runtime_verified` are backed by an executable check.
 * `model_inferred` is a model judgement and, by default, may not block a merge.
 */
export const EvidenceLevelSchema = z.enum(['tool_verified', 'runtime_verified', 'model_inferred']);
export type EvidenceLevel = z.infer<typeof EvidenceLevelSchema>;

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
