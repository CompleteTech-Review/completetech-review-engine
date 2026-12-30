import { z } from 'zod';
import { assessJourneyWiseCi } from './journey-wise-ci.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const expectedSchema = z.strictObject({
  kind: z.enum(['destination', 'state']),
  value: z.string().trim().min(1).max(1024),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).max(256),
    headSha: scopeSchema.shape.headSha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  evidence: z.array(z.unknown()).max(2000),
  reviewedFlow: z.strictObject({
    id: z.string().trim().min(1).max(256),
    steps: z
      .array(z.strictObject({ id: z.string().trim().min(1).max(256), expected: expectedSchema }))
      .min(1)
      .max(500),
  }),
  attempts: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(256),
        flowId: z.string().trim().min(1).max(256),
        executed: z.boolean(),
        status: z.enum(['completed', 'interrupted']),
      }),
    )
    .max(2000),
  assertions: z
    .array(
      z.strictObject({
        flowId: z.string().trim().min(1).max(256),
        stepId: z.string().trim().min(1).max(256),
        expected: expectedSchema,
        attemptId: z.string().trim().min(1).max(256),
        outcome: z.enum(['passed', 'failed']),
        findingLink: z.strictObject({
          findingId: z.string().min(1).max(256),
          installationId: z.number().int().positive().safe(),
          repositoryId: z.number().int().positive().safe(),
          headSha: scopeSchema.shape.headSha,
          evidenceRef: z.string().trim().min(1).max(1024),
        }),
      }),
    )
    .max(2000),
});

/** Evaluates normalized assertions; caller must authenticate and validate the trusted links. */
export function assessJourneyStepAssertions(input: unknown) {
  const parsed = inputSchema.parse(input);
  const stepById = new Map(parsed.reviewedFlow.steps.map((step) => [step.id, step]));
  const attemptById = new Map(parsed.attempts.map((attempt) => [attempt.id, attempt]));
  const derivedEvidence = parsed.assertions.flatMap((assertion) => {
    const step = stepById.get(assertion.stepId);
    const attempt = attemptById.get(assertion.attemptId);
    const link = assertion.findingLink;
    if (
      assertion.outcome !== 'failed' ||
      assertion.flowId !== parsed.reviewedFlow.id ||
      !step ||
      assertion.expected.kind !== step.expected.kind ||
      assertion.expected.value !== step.expected.value ||
      !attempt?.executed ||
      attempt.status !== 'completed' ||
      attempt.flowId !== parsed.reviewedFlow.id ||
      link.findingId !== parsed.finding.id ||
      link.installationId !== parsed.scope.installationId ||
      link.repositoryId !== parsed.scope.repositoryId ||
      link.headSha !== parsed.scope.headSha
    ) {
      return [];
    }
    return [
      {
        ...parsed.scope,
        findingId: parsed.finding.id,
        kind: 'playwright-journey' as const,
        tier: 1 as const,
        outcome: 'test_reproduced' as const,
        evidenceRef: link.evidenceRef,
      },
    ];
  });
  return assessJourneyWiseCi({
    scope: parsed.scope,
    finding: parsed.finding,
    complete: parsed.complete,
    evidence: [...parsed.evidence, ...derivedEvidence],
  });
}
