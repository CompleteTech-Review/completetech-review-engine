import { z } from 'zod';
import {
  CostWiseFindingSchema,
  INFRA_SENTRY_PROMPT,
  InfraSentryFindingSchema,
  buildCostWisePrompt,
} from '@ctr/core';

const ModelEvidenceWireSchema = z.object({
  source: z.literal('model'),
  evidenceLevel: z.literal('model_inferred'),
  tier: z.number(),
  summary: z.string(),
});

const FindingFields = {
  id: z.string(),
  fingerprint: z.string(),
  title: z.string(),
  body: z.string(),
  severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  evidenceLevel: z.literal('model_inferred'),
  confidence: z.number(),
  file: z.string(),
  line: z.number().optional(),
  status: z.literal('open'),
  headSha: z.string(),
};

const InfraSentryWireSchema = z.object({
  ...FindingFields,
  agentId: z.literal('infra-sentry'),
  findingType: z.enum([
    'misconfiguration',
    'unsafe-default',
    'missing-resource-limit',
    'invalid-manifest',
  ]),
  evidence: ModelEvidenceWireSchema,
});

const CostWiseWireSchema = z.object({
  ...FindingFields,
  agentId: z.literal('cost-wise'),
  findingType: z.enum(['cost-regression', 'unused-resource', 'recurring-expense']),
  resource: z.string(),
});

function parseInfraSentry(findings: unknown) {
  const parsed = z.array(InfraSentryFindingSchema).parse(findings);
  for (const finding of parsed) {
    const keys = Object.keys(finding.evidence).sort();
    if (
      keys.join(',') !== 'details,evidenceLevel,source,summary,tier' ||
      Object.keys(finding.evidence.details).length !== 0 ||
      finding.evidence.tier !== 0
    ) {
      throw new TypeError('InfraSentry model evidence must contain only a tier-zero model summary');
    }
  }
  return parsed;
}

function parseCostWise(findings: unknown) {
  return z.array(CostWiseFindingSchema).parse(findings);
}

/** Registry-owned prompt and output contracts for the two infrastructure specialists. */
export const INFRASTRUCTURE_COST_CONTRACTS = Object.freeze({
  'infra-sentry': Object.freeze({
    rubricRef: Object.freeze({ key: 'infra-sentry-review-rubric', version: '0.1.0' }),
    suffix: (_context: string) => INFRA_SENTRY_PROMPT.instructions,
    wireSchema: z.object({ findings: z.array(InfraSentryWireSchema) }),
    parse: parseInfraSentry,
  }),
  'cost-wise': Object.freeze({
    rubricRef: Object.freeze({ key: 'cost-wise-review-rubric', version: '0.1.0' }),
    suffix: (context: string) => buildCostWisePrompt(context)[2].content,
    wireSchema: z.object({ findings: z.array(CostWiseWireSchema) }),
    parse: parseCostWise,
  }),
} satisfies Record<
  string,
  {
    readonly rubricRef: { readonly key: string; readonly version: string };
    readonly suffix: (context: string) => string;
    readonly wireSchema: z.ZodType;
    readonly parse: (findings: unknown) => unknown;
  }
>);
