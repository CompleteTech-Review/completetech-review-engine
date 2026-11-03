import { z } from 'zod';
import type { Finding } from './findings.js';

/**
 * Organization policy that turns findings into a blocking decision.
 *
 * Evidence levels are ordered by strength. A finding may block only when its
 * evidence is at least the effective floor (never weaker than `static_tool`) and
 * its severity is at least the configured threshold. `model_inferred` is advisory
 * and never blocks, even if a caller passes a relaxed policy.
 */
export const BlockingPolicySchema = z.object({
  minimumEvidenceLevel: z
    .enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'])
    .default('static_tool'),
  minimumSeverity: z.enum(['blocker', 'high', 'medium', 'low', 'info']).default('high'),
  minimumConfidence: z.number().min(0).max(1).default(0.7),
});
export type BlockingPolicy = z.infer<typeof BlockingPolicySchema>;

export const DEFAULT_BLOCKING_POLICY: BlockingPolicy = {
  minimumEvidenceLevel: 'static_tool',
  minimumSeverity: 'high',
  minimumConfidence: 0.7,
};

/** The weakest evidence level that may ever block a merge. */
export const MINIMUM_BLOCKING_EVIDENCE_LEVEL = 'static_tool' as const;

const SEVERITY_RANK = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  blocker: 4,
} as const;

const EVIDENCE_RANK = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
} as const;

export interface BlockingDecision {
  readonly blocking: boolean;
  readonly reason: string;
}

export function evaluateBlocking(
  finding: Pick<Finding, 'severity' | 'evidenceLevel' | 'confidence' | 'status'>,
  policy: BlockingPolicy = DEFAULT_BLOCKING_POLICY,
): BlockingDecision {
  if (finding.status !== 'open' && finding.status !== 'regressed') {
    return { blocking: false, reason: `finding is ${finding.status}` };
  }
  const effectiveFloor =
    EVIDENCE_RANK[policy.minimumEvidenceLevel] > EVIDENCE_RANK[MINIMUM_BLOCKING_EVIDENCE_LEVEL]
      ? policy.minimumEvidenceLevel
      : MINIMUM_BLOCKING_EVIDENCE_LEVEL;
  if (EVIDENCE_RANK[finding.evidenceLevel] < EVIDENCE_RANK[effectiveFloor]) {
    return {
      blocking: false,
      reason: `evidence ${finding.evidenceLevel} is below ${effectiveFloor}`,
    };
  }
  if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[policy.minimumSeverity]) {
    return {
      blocking: false,
      reason: `severity ${finding.severity} is below ${policy.minimumSeverity}`,
    };
  }
  if (finding.confidence < policy.minimumConfidence) {
    return {
      blocking: false,
      reason: `confidence ${finding.confidence} is below ${policy.minimumConfidence}`,
    };
  }
  return { blocking: true, reason: 'finding meets the blocking policy' };
}
