import { z } from 'zod';
import { assessDataStewardCi } from './data-steward-ci.js';

const identifier = z.string().min(1).max(128).regex(/\S/);
const timestamp = z.string().datetime({ offset: true });
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const associationSchema = z.strictObject({
  assetId: identifier,
  ruleRevision: identifier,
  windowStart: timestamp,
  windowEnd: timestamp,
  assertionId: identifier,
  findingId: identifier,
});
const assertionSchema = associationSchema;
const observationSchema = associationSchema.extend({
  attemptId: identifier,
  applicable: z.boolean(),
  observedAt: timestamp,
  outcome: z.enum([
    'passed',
    'failed',
    'pending-deadline',
    'excluded',
    'verification-incomplete',
    'fixture-unavailable',
  ]),
  verification: z.enum(['complete', 'incomplete', 'unavailable']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: identifier,
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  assertions: z.array(assertionSchema).max(1000),
  observations: z.array(observationSchema).max(1000),
});

const associationKey = (item: z.infer<typeof associationSchema>) =>
  JSON.stringify([
    item.assetId,
    item.ruleRevision,
    item.windowStart,
    item.windowEnd,
    item.assertionId,
    item.findingId,
  ]);

/** Projects trusted normalized retention harness facts through the shared CI assessor. */
export function assessDataStewardRetentionHarness(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    throw new Error('Invalid DataSteward retention harness summary');
  }

  const assertions = new Set<string>();
  for (const assertion of parsed.assertions) {
    if (Date.parse(assertion.windowStart) > Date.parse(assertion.windowEnd)) {
      throw new Error('Invalid DataSteward retention harness summary');
    }
    const key = associationKey(assertion);
    if (assertions.has(key)) throw new Error('Invalid DataSteward retention harness summary');
    assertions.add(key);
  }

  const attempts = new Set<string>();
  for (const observation of parsed.observations) {
    if (
      Date.parse(observation.windowStart) > Date.parse(observation.windowEnd) ||
      attempts.has(observation.attemptId)
    ) {
      throw new Error('Invalid DataSteward retention harness summary');
    }
    attempts.add(observation.attemptId);
  }

  const evidence = parsed.observations
    .filter(
      (item) =>
        assertions.has(associationKey(item)) &&
        item.applicable &&
        item.outcome === 'failed' &&
        item.verification === 'complete' &&
        Date.parse(item.observedAt) >= Date.parse(item.windowStart) &&
        Date.parse(item.observedAt) <= Date.parse(item.windowEnd),
    )
    .map((item) => ({
      ...parsed.scope,
      findingId: item.findingId,
      tool: 'retention-harness' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome: 'reproduced' as const,
      evidenceRef: 'retention-harness',
    }));

  return assessDataStewardCi(
    {
      scope: parsed.scope,
      finding: parsed.finding,
      complete: parsed.complete,
      evidence,
    },
    reviewScope,
  );
}
