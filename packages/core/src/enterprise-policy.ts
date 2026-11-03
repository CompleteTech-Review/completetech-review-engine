import { z } from 'zod';
import { RiskLevelSchema } from './routing.js';

const NonEmptyString = z.string().trim().min(1);

/**
 * Metadata sent to a custom enterprise rule. Do not put prompts, source bodies,
 * credentials or other secrets in `attributes`; the OPA adapter forwards it to the
 * enterprise policy service.
 */
export const EnterprisePolicyRequestSchema = z
  .object({
    action: NonEmptyString,
    tenantId: NonEmptyString,
    repository: NonEmptyString,
    risk: RiskLevelSchema,
    labels: z.array(NonEmptyString).default([]),
    changedPaths: z.array(z.string()).default([]),
    attributes: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type EnterprisePolicyRequestInput = z.input<typeof EnterprisePolicyRequestSchema>;
export type EnterprisePolicyRequest = z.infer<typeof EnterprisePolicyRequestSchema>;

export const EnterprisePolicyBaseSchema = z
  .object({
    allowed: z.boolean(),
    reasons: z.array(z.string()).default([]),
  })
  .strict();
export type EnterprisePolicyBaseInput = z.input<typeof EnterprisePolicyBaseSchema>;
export type EnterprisePolicyBase = z.infer<typeof EnterprisePolicyBaseSchema>;

/** The exact result shape accepted from an OPA/Rego decision document. */
export const EnterpriseRuleDecisionSchema = z
  .object({
    allowed: z.boolean(),
    reasons: z.array(NonEmptyString).default([]),
    ruleId: NonEmptyString.optional(),
  })
  .strict();
export type EnterpriseRuleDecision = z.infer<typeof EnterpriseRuleDecisionSchema>;

export const EnterprisePolicyEvaluationSchema = z
  .object({
    evaluated: z.literal(true),
    allowed: z.boolean(),
    reasons: z.array(z.string()),
    ruleId: NonEmptyString.optional(),
    failedClosed: z.boolean(),
    evaluatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type EnterprisePolicyEvaluation = z.infer<typeof EnterprisePolicyEvaluationSchema>;

/**
 * The combined effective decision and the recorded enterprise evaluation. `allowed`
 * is the base decision AND the enterprise decision, so a custom rule can only tighten.
 */
export const EnterprisePolicyDecisionSchema = z
  .object({
    allowed: z.boolean(),
    reasons: z.array(z.string()),
    enterprise: EnterprisePolicyEvaluationSchema.nullable(),
  })
  .strict();
export type EnterprisePolicyDecision = z.infer<typeof EnterprisePolicyDecisionSchema>;

/** A custom evaluator, typically an OPA REST client, returns the raw rule document. */
export type EnterprisePolicyEvaluator = (request: EnterprisePolicyRequest) => Promise<unknown>;

/**
 * Combine a base policy decision with an optional custom enterprise rule.
 *
 * - A successful custom `allowed: true` can never turn a base deny into an allow.
 * - A custom `allowed: false` always denies and contributes its reasons.
 * - An evaluator exception, malformed response or invalid decision fails closed.
 * - The returned decision carries the enterprise evaluation record for audit/telemetry.
 */
export async function evaluateEnterprisePolicy(
  baseDecision: EnterprisePolicyBaseInput,
  request: EnterprisePolicyRequestInput,
  evaluator?: EnterprisePolicyEvaluator,
): Promise<EnterprisePolicyDecision> {
  const base = EnterprisePolicyBaseSchema.parse(baseDecision);
  const parsedRequest = EnterprisePolicyRequestSchema.parse(request);

  if (evaluator === undefined) {
    return EnterprisePolicyDecisionSchema.parse({
      allowed: base.allowed,
      reasons: [...new Set(base.reasons)],
      enterprise: null,
    });
  }

  const evaluatedAt = new Date().toISOString();
  let enterprise: EnterprisePolicyEvaluation;

  try {
    const raw = await evaluator(parsedRequest);
    const rule = EnterpriseRuleDecisionSchema.parse(raw);
    const reasons =
      rule.allowed || rule.reasons.length > 0
        ? [...new Set(rule.reasons)]
        : ['enterprise policy denied the request'];
    enterprise = EnterprisePolicyEvaluationSchema.parse({
      evaluated: true,
      allowed: rule.allowed,
      reasons,
      ...(rule.ruleId === undefined ? {} : { ruleId: rule.ruleId }),
      failedClosed: false,
      evaluatedAt,
    });
  } catch {
    enterprise = EnterprisePolicyEvaluationSchema.parse({
      evaluated: true,
      allowed: false,
      reasons: ['enterprise policy evaluation failed'],
      failedClosed: true,
      evaluatedAt,
    });
  }

  const reasons = [
    ...new Set([...base.reasons, ...(enterprise.allowed ? [] : enterprise.reasons)]),
  ];

  return EnterprisePolicyDecisionSchema.parse({
    allowed: base.allowed && enterprise.allowed,
    reasons,
    enterprise,
  });
}
