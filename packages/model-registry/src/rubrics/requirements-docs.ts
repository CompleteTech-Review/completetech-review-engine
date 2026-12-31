import {
  DocSmithFindingSchema,
  SpecTraceFindingSchema,
  buildDocSmithPrompt,
  buildSharedSpecialistPrefix,
  buildSpecTracePrompt,
  type DocSmithFinding,
} from '@ctr/core';
import { z } from 'zod';

const findingWire = z.object({
  id: z.string(),
  fingerprint: z.string(),
  agentId: z.string(),
  title: z.string(),
  body: z.string(),
  severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  evidenceLevel: z.string(),
  confidence: z.number(),
  file: z.string(),
  line: z.number().optional(),
  status: z.string(),
  headSha: z.string(),
});

function suffixFrom(
  builder: typeof buildSpecTracePrompt | typeof buildDocSmithPrompt,
  context: string,
) {
  // Keep the shared context in the two leading cached-prefix messages only.
  return builder(context).slice(2);
}

export const requirementsDocsContracts = {
  'spec-trace': {
    rubricRef: { key: 'spec-trace-review-rubric', version: '0.1.0' },
    suffix: (context: string) => suffixFrom(buildSpecTracePrompt, context),
    fields: z.strictObject({ requirement: z.string() }),
    wire: z.object({
      findings: z.array(
        findingWire.extend({
          agentId: z.literal('spec-trace'),
          evidenceLevel: z.literal('model_inferred'),
          status: z.literal('open'),
          findingType: z.enum([
            'missing-requirement',
            'incorrect-calculation',
            'broken-workflow',
            'acceptance-criteria-coverage',
          ]),
          requirement: z.string(),
        }),
      ),
    }),
    parse(findings: unknown) {
      if (!Array.isArray(findings)) throw new TypeError('findings must be an array');
      return findings.map((finding) => SpecTraceFindingSchema.parse(finding));
    },
  },
  'doc-smith': {
    rubricRef: { key: 'doc-smith-review-rubric', version: '0.1.0' },
    suffix: (context: string) => suffixFrom(buildDocSmithPrompt, context),
    fields: z.strictObject({ affectedAudience: z.string(), recommendation: z.string() }),
    wire: z.object({
      findings: z.array(
        findingWire.extend({
          agentId: z.literal('doc-smith'),
          evidenceLevel: z.literal('model_inferred'),
          status: z.literal('open'),
          findingType: z.enum([
            'missing-documentation',
            'outdated-documentation',
            'broken-example',
            'onboarding-friction',
          ]),
          affectedAudience: z.string(),
          recommendation: z.string(),
        }),
      ),
    }),
    parse(findings: unknown): DocSmithFinding[] {
      if (!Array.isArray(findings)) throw new TypeError('findings must be an array');
      return findings.map((finding) => DocSmithFindingSchema.parse(finding));
    },
  },
} as const;

export function buildRequirementsDocsInvocation(
  agent: keyof typeof requirementsDocsContracts,
  context: string,
) {
  const contract = requirementsDocsContracts[agent];
  const prefix = buildSharedSpecialistPrefix(context);
  const messages = [...prefix, ...contract.suffix(context)];
  return Object.freeze({
    promptCompatibility: 'ctr-review/v1' as const,
    messages: Object.freeze(messages.map((message) => Object.freeze(message))),
    structuredOutput: Object.freeze({
      name: `${agent.replace('-', '_')}_findings_v1`,
      schema: contract.wire,
    }),
  });
}
