import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPlatformScoutEvidence } from './platform-scout-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const nonBlank = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});

const targetSchema = z.strictObject({
  platform: nonBlank(100),
  version: nonBlank(100),
  deviceProfile: nonBlank(200),
});

const associationSchema = scopeSchema.extend({
  ...targetSchema.shape,
  suite: nonBlank(200),
  caseId: nonBlank(512),
  findingId: nonBlank(512),
  verified: z.boolean(),
});

const resultSchema = scopeSchema.extend({
  ...targetSchema.shape,
  suite: nonBlank(200),
  caseId: nonBlank(512),
  kind: z.enum(['test', 'build']),
  status: z.enum(['passed', 'failed', 'skipped', 'inconclusive']),
  verified: z.boolean(),
  evidenceRef: nonBlank(200),
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id: nonBlank(512), headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  expectedTargets: z
    .array(targetSchema)
    .min(1)
    .max(100)
    .refine((targets) => new Set(targets.map(targetKey)).size === targets.length, {
      message: 'expectedTargets must be distinct',
    }),
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  results: z.array(resultSchema).max(1000),
});

type Target = z.infer<typeof targetSchema>;
type Result = z.infer<typeof resultSchema>;

export interface RepeatedEmulatorCase {
  platform: string;
  version: string;
  deviceProfile: string;
  suite: string;
  caseId: string;
  count: number;
  statuses: Result['status'][];
  conflict: boolean;
}

export interface PlatformEmulatorCasesAssessment {
  evidenceLevel: ReturnType<typeof assessPlatformScoutEvidence>['evidenceLevel'];
  evidenceRefs: string[];
  card: string;
  summary: string;
  complete: boolean;
  expectedTargets: Target[];
  executedTargets: Target[];
  missingTargets: Target[];
  skippedTargets: Target[];
  unexpectedTargets: Target[];
  repeatedCases: RepeatedEmulatorCase[];
  ignoredBuildFailures: number;
  ignoredUnverifiedResults: number;
  ignoredUncorrelatedFailures: number;
}

function targetKey(target: Target): string {
  return JSON.stringify([target.platform, target.version, target.deviceProfile]);
}

function caseKey(target: Target, suite: string, caseId: string): string {
  return JSON.stringify([target.platform, target.version, target.deviceProfile, suite, caseId]);
}

function assertScopeMatch(scope: z.infer<typeof scopeSchema>, item: z.infer<typeof scopeSchema>) {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  ) {
    throw new Error('Platform emulator cases scope mismatch');
  }
}

/**
 * Offline projection of normalized emulator results. Target identities and
 * independently verified suite/case associations must be supplied by callers.
 * This helper does not launch emulators or establish source authenticity.
 */
export function assessPlatformEmulatorCases(input: unknown): PlatformEmulatorCasesAssessment {
  const { scope, finding, expectedTargets, complete, associations, results } =
    inputSchema.parse(input);
  if (finding.headSha !== scope.headSha) throw new Error('Platform emulator cases scope mismatch');
  for (const association of associations) assertScopeMatch(scope, association);
  for (const result of results) assertScopeMatch(scope, result);

  const expectedByKey = new Map(expectedTargets.map((target) => [targetKey(target), target]));
  const sortedExpected = [...expectedTargets].sort((a, b) =>
    targetKey(a).localeCompare(targetKey(b)),
  );
  const findingIdsByCase = new Map<string, Set<string>>();
  for (const association of associations) {
    if (
      !association.verified ||
      association.findingId !== finding.id ||
      !expectedByKey.has(targetKey(association))
    )
      continue;
    const key = caseKey(association, association.suite, association.caseId);
    const ids = findingIdsByCase.get(key) ?? new Set<string>();
    ids.add(association.findingId);
    findingIdsByCase.set(key, ids);
  }

  let ignoredBuildFailures = 0;
  let ignoredUnverifiedResults = 0;
  let ignoredUncorrelatedFailures = 0;
  const unexpected = new Map<string, Target>();
  const testResultsByTarget = new Map<string, Result[]>();
  const resultsByCase = new Map<string, Result[]>();
  for (const result of results) {
    const key = targetKey(result);
    if (!expectedByKey.has(key)) {
      unexpected.set(key, {
        platform: result.platform,
        version: result.version,
        deviceProfile: result.deviceProfile,
      });
      continue;
    }
    if (result.kind === 'build') {
      if (result.status === 'failed') ignoredBuildFailures += 1;
      continue;
    }
    if (!result.verified) {
      ignoredUnverifiedResults += 1;
      continue;
    }
    const targetResults = testResultsByTarget.get(key) ?? [];
    targetResults.push(result);
    testResultsByTarget.set(key, targetResults);
    const resultKey = caseKey(result, result.suite, result.caseId);
    const group = resultsByCase.get(resultKey) ?? [];
    group.push(result);
    resultsByCase.set(resultKey, group);
  }

  const executedTargets: Target[] = [];
  const missingTargets: Target[] = [];
  const skippedTargets: Target[] = [];
  for (const target of sortedExpected) {
    const targetResults = testResultsByTarget.get(targetKey(target)) ?? [];
    if (targetResults.length === 0) missingTargets.push(target);
    else if (targetResults.every((result) => result.status === 'skipped'))
      skippedTargets.push(target);
    else executedTargets.push(target);
  }

  const repeatedCases: RepeatedEmulatorCase[] = [];
  const evidence: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    tool: 'emulators';
    tier: 1;
    outcome: 'reproduced' | 'passed' | 'inconclusive';
    source: 'test';
    evidenceLevel: 'test_reproduced';
    evidenceRef: string;
  }> = [];

  for (const [key, group] of resultsByCase) {
    const first = group[0]!;
    const statuses = [...new Set(group.map((result) => result.status))].sort();
    const conflict = statuses.length > 1;
    if (group.length > 1) {
      repeatedCases.push({
        platform: first.platform,
        version: first.version,
        deviceProfile: first.deviceProfile,
        suite: first.suite,
        caseId: first.caseId,
        count: group.length,
        statuses,
        conflict,
      });
    }
    const findingIds = findingIdsByCase.get(key);
    if (!findingIds) {
      if (group.some((result) => result.status === 'failed')) ignoredUncorrelatedFailures += 1;
      continue;
    }
    const outcome = conflict
      ? 'inconclusive'
      : first.status === 'failed'
        ? 'reproduced'
        : first.status === 'passed'
          ? 'passed'
          : 'inconclusive';
    for (const findingId of findingIds) {
      for (const result of group) {
        evidence.push({
          installationId: scope.installationId,
          repositoryId: scope.repositoryId,
          headSha: scope.headSha,
          findingId,
          tool: 'emulators',
          tier: 1,
          outcome,
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: result.evidenceRef,
        });
      }
    }
  }
  repeatedCases.sort((a, b) =>
    caseKey(a, a.suite, a.caseId).localeCompare(caseKey(b, b.suite, b.caseId)),
  );

  const effectiveComplete = complete && missingTargets.length === 0 && skippedTargets.length === 0;
  const assessment = assessPlatformScoutEvidence({
    scope,
    finding,
    complete: effectiveComplete,
    evidence,
  });
  return {
    ...assessment,
    complete: effectiveComplete,
    expectedTargets: sortedExpected,
    executedTargets,
    missingTargets,
    skippedTargets,
    unexpectedTargets: [...unexpected.values()].sort((a, b) =>
      targetKey(a).localeCompare(targetKey(b)),
    ),
    repeatedCases,
    ignoredBuildFailures,
    ignoredUnverifiedResults,
    ignoredUncorrelatedFailures,
  };
}
