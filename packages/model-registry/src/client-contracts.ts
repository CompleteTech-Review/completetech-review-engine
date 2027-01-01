import { z } from 'zod';
import {
  ApiShieldFindingSchema,
  FrontendForgeResponseSchema,
  buildApiShieldPrompt,
  buildFrontendForgePrompt,
  checkProviderRequest,
  type Finding,
} from '@ctr/core';

const CommonFindingWireShape = {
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
};

const FrontendForgeWireSchema = z.object({
  findings: z.array(
    z.object({
      ...CommonFindingWireShape,
      findingType: z.enum([
        'state-management',
        'lifecycle-defect',
        'component-defect',
        'framework-specific-fix',
      ]),
      recommendation: z.string(),
    }),
  ),
});

const ApiShieldWireSchema = z.object({
  findings: z.array(
    z.object({
      ...CommonFindingWireShape,
      findingType: z.enum([
        'contract-defect',
        'response-inconsistency',
        'validation-failure',
        'api-design-improvement',
      ]),
      endpoint: z.string(),
    }),
  ),
});

function parseApiShield(findings: unknown): Finding[] {
  const parsed = z.array(ApiShieldFindingSchema).max(1000).parse(findings);
  if (!Array.isArray(findings)) return parsed;
  return parsed.map((finding, index) => {
    const original = findings[index];
    return original !== null && typeof original === 'object' && 'endpoint' in original
      ? { ...finding, endpoint: original.endpoint }
      : finding;
  });
}

type ClientContract = Readonly<{
  rubricRef: Readonly<{ key: string; version: string }>;
  suffix: (context: string) => string;
  fields: z.ZodType;
  parse: (findings: unknown) => Finding[];
}>;

function instructions(
  context: string,
  build: typeof buildFrontendForgePrompt | typeof buildApiShieldPrompt,
): string {
  const messages = build(context);
  return messages[1].content;
}

export const clientContracts = {
  'frontend-forge': {
    rubricRef: { key: 'frontend-forge-review-rubric', version: '0.1.0' },
    suffix: (context: string) => instructions(context, buildFrontendForgePrompt),
    fields: FrontendForgeWireSchema,
    parse: (findings: unknown) => FrontendForgeResponseSchema.parse({ findings }).findings,
  },
  'api-shield': {
    rubricRef: { key: 'api-shield-review-rubric', version: '0.1.0' },
    suffix: (context: string) => instructions(context, buildApiShieldPrompt),
    fields: ApiShieldWireSchema,
    parse: parseApiShield,
  },
} as const satisfies Readonly<Record<string, ClientContract>>;

export function compileClientContract(provider: string, agent: keyof typeof clientContracts) {
  const contract = clientContracts[agent];
  return checkProviderRequest<unknown>(
    provider,
    { streaming: false, structuredOutput: true },
    {
      model: 'contract-check',
      messages: [{ role: 'user', content: 'contract check' }],
      maxOutputTokens: 1024,
      structuredOutput: { name: `${agent}_findings_v1`, schema: contract.fields },
    },
    'invoke',
  );
}
