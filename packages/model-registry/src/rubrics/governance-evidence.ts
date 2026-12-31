import { z } from 'zod';
import {
  FindingSchema,
  ModelGuardFindingSchema,
  PolicyAuditFindingSchema,
  buildModelGuardPrompt,
  buildPolicyAuditPrompt,
} from '@ctr/core';
import { TrustKeeperResponseSchema, buildTrustKeeperPrompt } from '@ctr/review';

const EvidenceWireSchema = z.object({
  source: z.literal('model'),
  evidenceLevel: z.literal('model_inferred'),
  tier: z.literal(0),
  summary: z.string(),
});

const ModelGuardWireSchema = z.object({
  findings: z.array(
    z.object({
      findingType: z.enum([
        'prompt-injection',
        'unsafe-tool-execution',
        'missing-output-validation',
      ]),
      evidence: EvidenceWireSchema,
    }),
  ),
});

const PolicyAuditWireSchema = z.object({
  findings: z.array(
    z.object({
      findingType: z.enum(['license-incompatibility', 'missing-notice', 'policy-violation']),
      evidence: EvidenceWireSchema,
    }),
  ),
});

const TrustKeeperWireSchema = z.object({
  findings: z.array(
    z.object({
      type: z.enum([
        'authorization-bypass',
        'session-weakness',
        'tenant-isolation',
        'privacy-leak',
      ]),
      title: z.string(),
      file: z.string(),
      line: z.number().optional(),
      explanation: z.string(),
      recommendation: z.string(),
      evidenceLevel: z.literal('model_inferred'),
    }),
  ),
});

function modelGuardSuffix(context: string): string {
  const messages = buildModelGuardPrompt(context);
  return messages[messages.length - 1]!.content;
}

function policyAuditSuffix(context: string): string {
  const messages = buildPolicyAuditPrompt(context);
  return messages[messages.length - 1]!.content;
}

function trustKeeperSuffix(context: string): string {
  const prompt = buildTrustKeeperPrompt(context);
  return prompt.slice(context.length);
}

function parseModelGuard(findings: unknown[]) {
  return findings.map((finding) => {
    const row = finding as { findingType?: unknown; evidence?: unknown };
    ModelGuardWireSchema.parse({
      findings: [{ findingType: row.findingType, evidence: row.evidence }],
    });
    return ModelGuardFindingSchema.parse(finding);
  });
}

function parsePolicyAudit(findings: unknown[]) {
  return findings.map((finding) => {
    const row = finding as { findingType?: unknown; evidence?: unknown };
    PolicyAuditWireSchema.parse({
      findings: [{ findingType: row.findingType, evidence: row.evidence }],
    });
    return PolicyAuditFindingSchema.parse(finding);
  });
}

function parseTrustKeeper(findings: unknown[]) {
  return findings.map((finding) => {
    const row = FindingSchema.extend({
      findingType: z.enum([
        'authorization-bypass',
        'session-weakness',
        'tenant-isolation',
        'privacy-leak',
      ]),
      recommendation: z.string(),
    })
      .strict()
      .parse(finding);
    const projection = TrustKeeperResponseSchema.parse({
      findings: [
        {
          type: row.findingType,
          title: row.title,
          file: row.file,
          ...(row.line === undefined ? {} : { line: row.line }),
          explanation: row.body,
          recommendation: row.recommendation,
          evidenceLevel: row.evidenceLevel,
        },
      ],
    });
    if (row.agentId !== 'trust-keeper') throw new Error('Finding agent does not match TrustKeeper');
    return { ...row, findingType: projection.findings[0]!.type };
  });
}

export const GOVERNANCE_EVIDENCE_CONTRACTS = {
  'model-guard': {
    rubricRef: { key: 'model-guard-review-rubric', version: '0.1.0' },
    suffix: modelGuardSuffix,
    fields: ModelGuardWireSchema,
    parse: parseModelGuard,
  },
  'policy-audit': {
    rubricRef: { key: 'policy-audit-review-rubric', version: '0.1.0' },
    suffix: policyAuditSuffix,
    fields: PolicyAuditWireSchema,
    parse: parsePolicyAudit,
  },
  'trust-keeper': {
    rubricRef: { key: 'trust-keeper-review-rubric', version: '0.1.0' },
    suffix: trustKeeperSuffix,
    fields: TrustKeeperWireSchema,
    parse: parseTrustKeeper,
  },
} as const;
