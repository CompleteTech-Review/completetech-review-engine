import { z } from 'zod';
import { assessJourneyWiseCi } from './journey-wise-ci.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const idSchema = z.string().trim().min(1).max(256);
const findingSchema = z.strictObject({
  id: idSchema,
  headSha: scopeSchema.shape.headSha,
  evidenceLevel: z.literal('model_inferred'),
});
const attemptSchema = scopeSchema.extend({
  project: idSchema,
  testId: idSchema,
  attemptId: idSchema,
  status: z.enum(['failed', 'passed', 'skipped', 'timed_out']),
  findingId: idSchema.optional(),
});
const artifactSchema = attemptSchema.extend({
  kind: z.enum(['playwright-journey', 'screenshot', 'trace']),
  tier: z.union([z.literal(1), z.literal(2)]),
  outcome: z.enum(['observed', 'test_reproduced', 'runtime_verified']),
  evidenceRef: z.string().trim().min(1).max(1024),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  attempts: z.array(attemptSchema).max(2000),
  artifacts: z.array(artifactSchema).max(2000),
});

type Scope = z.infer<typeof scopeSchema>;
type Attempt = z.infer<typeof attemptSchema>;
type Artifact = z.infer<typeof artifactSchema>;

function inScope(value: Scope, scope: Scope): boolean {
  return (
    value.installationId === scope.installationId &&
    value.repositoryId === scope.repositoryId &&
    value.headSha === scope.headSha
  );
}

function groupKey(value: Pick<Attempt, 'project' | 'testId' | 'attemptId'> & Scope): string {
  return JSON.stringify([
    value.installationId,
    value.repositoryId,
    value.headSha,
    value.project,
    value.testId,
    value.attemptId,
  ]);
}

/**
 * Assesses only artifacts linked to a failed, current-scope attempt that is
 * explicitly linked to this finding. Inputs are normalized observations; this
 * function does not authenticate their producer or inspect Playwright archives.
 */
export function assessJourneyTraceAttempts(input: unknown) {
  const { scope, finding, complete, attempts, artifacts } = inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('JourneyWise CI finding head mismatch.');

  const attemptsByKey = new Map<string, Attempt[]>();
  for (const item of attempts) {
    const key = groupKey(item);
    const group = attemptsByKey.get(key) ?? [];
    group.push(item);
    attemptsByKey.set(key, group);
  }

  const artifactsByKey = new Map<string, Artifact[]>();
  for (const item of artifacts) {
    const key = groupKey(item);
    const group = artifactsByKey.get(key) ?? [];
    group.push(item);
    artifactsByKey.set(key, group);
  }

  const assessments: Array<{
    project: string;
    testId: string;
    attemptId: string;
    evidenceLevel: string;
    notice: string;
    evidenceRefs: string[];
  }> = [];
  const consumed = new Set<Artifact>();

  for (const [key, groupedAttempts] of attemptsByKey) {
    const attempt = groupedAttempts[0];
    if (
      !attempt ||
      !inScope(attempt, scope) ||
      attempt.status !== 'failed' ||
      groupedAttempts.some(
        (item) => item.status !== attempt.status || item.findingId !== attempt.findingId,
      )
    )
      continue;
    const linkedAttempts = groupedAttempts.filter((item) => item.findingId === finding.id);
    if (linkedAttempts.length !== 1) continue;

    const matchingArtifacts = (artifactsByKey.get(key) ?? []).filter(
      (item) => inScope(item, scope) && item.status === 'failed' && item.findingId === finding.id,
    );
    if (matchingArtifacts.length === 0) continue;

    const artifactsByRef = new Map<string, Artifact[]>();
    for (const item of matchingArtifacts) {
      const group = artifactsByRef.get(item.evidenceRef) ?? [];
      group.push(item);
      artifactsByRef.set(item.evidenceRef, group);
    }
    const uniqueArtifacts: Artifact[] = [];
    for (const group of artifactsByRef.values()) {
      const first = group[0];
      if (!first) continue;
      const conflict = group.some(
        (item) =>
          item.kind !== first.kind || item.tier !== first.tier || item.outcome !== first.outcome,
      );
      if (conflict) continue;
      uniqueArtifacts.push(first);
      for (const item of group) consumed.add(item);
    }
    if (uniqueArtifacts.length === 0) continue;
    const result = assessJourneyWiseCi({
      scope,
      finding,
      complete,
      evidence: uniqueArtifacts.map((item) => ({
        ...scope,
        findingId: finding.id,
        kind: item.kind,
        tier: item.tier,
        outcome: item.outcome,
        evidenceRef: item.evidenceRef,
      })),
    });
    assessments.push({
      project: attempt.project,
      testId: attempt.testId,
      attemptId: attempt.attemptId,
      evidenceLevel: result.evidenceLevel,
      notice: result.notice,
      evidenceRefs: result.evidenceRefs,
    });
  }

  const levelRank = { model_inferred: 0, test_reproduced: 1, runtime_verified: 2 } as const;
  const evidenceLevel = assessments.reduce(
    (level, item) => {
      return levelRank[item.evidenceLevel as keyof typeof levelRank] > levelRank[level]
        ? (item.evidenceLevel as keyof typeof levelRank)
        : level;
    },
    'model_inferred' as keyof typeof levelRank,
  );
  const unmatchedEvidenceRefs = [
    ...new Set(artifacts.filter((item) => !consumed.has(item)).map((item) => item.evidenceRef)),
  ];
  const notice =
    assessments.find((item) => item.evidenceLevel !== 'model_inferred')?.notice ??
    assessments[0]?.notice ??
    (attempts.length > 0 || artifacts.length > 0
      ? complete
        ? 'CI evidence was available, but none matched this finding.'
        : 'The CI evidence snapshot is incomplete; no match was found in the available records.'
      : assessJourneyWiseCi({ scope, finding, complete, evidence: [] }).notice);

  return {
    evidenceLevel,
    notice,
    card: notice,
    summary: notice,
    assessments,
    unmatchedEvidenceRefs,
  };
}
