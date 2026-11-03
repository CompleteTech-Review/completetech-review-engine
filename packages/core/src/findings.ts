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

/**
 * The single authoritative source-to-level mapping. `assignEvidenceLevel` and the
 * exported rule table both derive from it, so they cannot drift.
 */
export const EVIDENCE_LEVEL_BY_SOURCE: Readonly<Record<EvidenceSource, EvidenceLevel>> =
  Object.freeze({
    model: 'model_inferred',
    static_tool: 'static_tool',
    test: 'test_reproduced',
    runtime: 'runtime_verified',
  });

export function assignEvidenceLevel(source: unknown): EvidenceLevel {
  return EVIDENCE_LEVEL_BY_SOURCE[EvidenceSourceSchema.parse(source)];
}

export const SeveritySchema = z.enum(['blocker', 'high', 'medium', 'low', 'info']);
export type Severity = z.infer<typeof SeveritySchema>;

/**
 * Ordering of finding severities from least to most severe. This is the single rank
 * table used by merge blocking, policy tightening and the publisher's display
 * threshold, so the three call sites cannot drift apart.
 */
export const SEVERITY_RANK: Readonly<Record<Severity, number>> = Object.freeze({
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  blocker: 4,
});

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
