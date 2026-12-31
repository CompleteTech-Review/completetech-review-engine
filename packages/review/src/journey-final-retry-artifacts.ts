import { z } from 'zod';
import { assessJourneyTraceAttempts } from './journey-trace-attempts.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}/u),
});
const id = z.string().trim().min(1).max(256);
const attemptSchema = scopeSchema.extend({
  project: id,
  testId: id,
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
  status: z.enum(['failed', 'passed', 'skipped', 'timed_out']),
  findingId: id.optional(),
});
const artifactSchema = attemptSchema.extend({
  kind: z.enum(['playwright-journey', 'screenshot', 'trace']),
  tier: z.union([z.literal(1), z.literal(2)]),
  outcome: z.enum(['observed', 'test_reproduced', 'runtime_verified']),
  evidenceRef: id.max(1024),
});
const findingSchema = z.strictObject({
  id,
  headSha: scopeSchema.shape.headSha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  attempts: z.array(attemptSchema).max(2000),
  artifacts: z.array(artifactSchema).max(2000),
});
type Attempt = z.infer<typeof attemptSchema>;
type Scope = z.infer<typeof scopeSchema>;

function scopeMatches(value: Scope, scope: Scope): boolean {
  return (
    value.installationId === scope.installationId &&
    value.repositoryId === scope.repositoryId &&
    value.headSha === scope.headSha
  );
}
function testKey(attempt: Pick<Attempt, 'project' | 'testId'>): string {
  return JSON.stringify([attempt.project, attempt.testId]);
}
function identityKey(attempt: Attempt): string {
  return JSON.stringify([testKey(attempt), attempt.attemptId]);
}

/**
 * Assesses only artifacts belonging to each caller-designated final Playwright
 * attempt. Inputs are bounded normalized metadata and opaque references; the
 * caller must authorize and verify the source, final marker and artifact link.
 */
export function assessJourneyFinalRetryArtifacts(input: unknown) {
  const snapshot = inputSchema.parse(input);
  if (snapshot.finding.headSha !== snapshot.scope.headSha)
    throw new TypeError('JourneyWise final retry finding head mismatch.');

  const groups = new Map<string, Attempt[]>();
  const seenAttempts = new Set<string>();
  for (const attempt of snapshot.attempts) {
    if (!scopeMatches(attempt, snapshot.scope))
      throw new TypeError('JourneyWise final retry attempt scope mismatch.');
    const identity = identityKey(attempt);
    if (seenAttempts.has(identity)) throw new TypeError('Duplicate JourneyWise retry attempt.');
    seenAttempts.add(identity);
    const key = testKey(attempt);
    const group = groups.get(key) ?? [];
    group.push(attempt);
    groups.set(key, group);
  }

  const selected: Attempt[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    if (
      group.length !== first.attemptCount ||
      group.some(
        (item) =>
          item.attemptCount !== first.attemptCount || item.finalAttemptId !== first.finalAttemptId,
      )
    )
      throw new TypeError('Inconsistent JourneyWise final retry selection.');
    const numbers = new Set(group.map((item) => item.attemptNumber));
    if (
      numbers.size !== group.length ||
      Array.from({ length: first.attemptCount }, (_, index) => index + 1).some(
        (number) => !numbers.has(number),
      )
    )
      throw new TypeError('Incomplete JourneyWise retry attempt inventory.');
    const finals = group.filter((item) => item.attemptId === first.finalAttemptId);
    if (finals.length !== 1 || finals[0]!.attemptNumber !== first.attemptCount)
      throw new TypeError('Missing or duplicate JourneyWise final retry attempt.');
    selected.push(finals[0]!);
  }

  const attemptsByIdentity = new Map(snapshot.attempts.map((item) => [identityKey(item), item]));
  for (const artifact of snapshot.artifacts) {
    if (!scopeMatches(artifact, snapshot.scope))
      throw new TypeError('JourneyWise final retry artifact scope mismatch.');
    const attempt = attemptsByIdentity.get(identityKey(artifact));
    if (attempt && (artifact.status !== attempt.status || artifact.findingId !== attempt.findingId))
      throw new TypeError('JourneyWise final retry artifact status or finding mismatch.');
  }

  const assessed = assessJourneyTraceAttempts({
    scope: snapshot.scope,
    finding: {
      id: snapshot.finding.id,
      headSha: snapshot.finding.headSha,
      evidenceLevel: 'model_inferred',
    },
    complete: true,
    attempts: selected.map(
      ({
        installationId,
        repositoryId,
        headSha,
        project,
        testId,
        attemptId,
        status,
        findingId,
      }) => ({
        installationId,
        repositoryId,
        headSha,
        project,
        testId,
        attemptId,
        status,
        findingId,
      }),
    ),
    artifacts: snapshot.artifacts.map(
      ({
        installationId,
        repositoryId,
        headSha,
        project,
        testId,
        attemptId,
        status,
        findingId,
        kind,
        tier,
        outcome,
        evidenceRef,
      }) => ({
        installationId,
        repositoryId,
        headSha,
        project,
        testId,
        attemptId,
        status,
        findingId,
        kind,
        tier,
        outcome,
        evidenceRef,
      }),
    ),
  });
  const rank = {
    model_inferred: 0,
    static_tool: 1,
    test_reproduced: 2,
    runtime_verified: 3,
  } as const;
  const evidenceLevel =
    rank[snapshot.finding.evidenceLevel] > rank[assessed.evidenceLevel as keyof typeof rank]
      ? snapshot.finding.evidenceLevel
      : assessed.evidenceLevel;
  return {
    ...assessed,
    evidenceLevel,
    evidenceRefs: assessed.assessments.flatMap((item) => item.evidenceRefs),
  };
}
