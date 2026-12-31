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

/** Compare validated ISO instants without discarding fractional digits. */
function compareInstants(left: string, right: string): number {
  const parts = (value: string) => {
    const match = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!match) throw new Error('Invalid DataSteward retention harness summary');
    const wholeSecond = Date.parse(`${match[1]}${match[3]}`);
    return { second: wholeSecond, fraction: match[2] ?? '' };
  };
  const a = parts(left);
  const b = parts(right);
  if (a.second !== b.second) return a.second < b.second ? -1 : 1;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const fractionA = a.fraction.padEnd(width, '0');
  const fractionB = b.fraction.padEnd(width, '0');
  return fractionA === fractionB ? 0 : fractionA < fractionB ? -1 : 1;
}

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
    if (compareInstants(assertion.windowStart, assertion.windowEnd) > 0) {
      throw new Error('Invalid DataSteward retention harness summary');
    }
    const key = associationKey(assertion);
    if (assertions.has(key)) throw new Error('Invalid DataSteward retention harness summary');
    assertions.add(key);
  }

  const attempts = new Set<string>();
  for (const observation of parsed.observations) {
    if (
      compareInstants(observation.windowStart, observation.windowEnd) > 0 ||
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
        compareInstants(item.observedAt, item.windowStart) >= 0 &&
        compareInstants(item.observedAt, item.windowEnd) <= 0,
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
