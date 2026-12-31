import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPlatformMatrixCoverage } from './platform-matrix-coverage.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const nonBlankId = (max: number) =>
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

const expectedProjectSchema = z.strictObject({
  project: nonBlankId(200),
  testIds: z
    .array(nonBlankId(512))
    .min(1)
    .max(1000)
    .refine((testIds) => new Set(testIds).size === testIds.length, {
      message: 'testIds must be distinct within a project',
    }),
});

const associationSchema = scopeSchema.extend({
  project: nonBlankId(200),
  testId: nonBlankId(512),
  findingId: nonBlankId(512),
  verified: z.boolean(),
});

const resultSchema = scopeSchema.extend({
  project: nonBlankId(200),
  testId: nonBlankId(512),
  title: nonBlankId(512),
  kind: z.enum(['test', 'build']),
  status: z.enum(['passed', 'failed', 'skipped', 'inconclusive']),
  verified: z.boolean(),
  evidenceRef: nonBlankId(200),
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: nonBlankId(512),
    headSha: sha,
    evidenceLevel: EvidenceLevelSchema,
  }),
  expectedTests: z
    .array(expectedProjectSchema)
    .min(1)
    .max(100)
    .refine(
      (projects) => new Set(projects.map(({ project }) => project)).size === projects.length,
      {
        message: 'expected project rosters must be distinct',
      },
    ),
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  results: z.array(resultSchema).max(1000),
});

type TestResult = z.infer<typeof resultSchema>;
type Pair = { project: string; testId: string };

export interface PlatformProjectTestCompletenessAssessment {
  evidenceLevel: ReturnType<typeof assessPlatformMatrixCoverage>['evidenceLevel'];
  evidenceRefs: string[];
  card: string;
  summary: string;
  complete: boolean;
  expectedTests: Pair[];
  executedTests: Pair[];
  missingTests: Pair[];
  skippedTests: Pair[];
  conflictingTests: Pair[];
  unexpectedTests: Pair[];
  ignoredBuildFailures: number;
  ignoredUnverifiedResults: number;
}

function pairKey(project: string, testId: string): string {
  return JSON.stringify([project, testId]);
}

function assertScopeMatch(
  scope: z.infer<typeof scopeSchema>,
  item: z.infer<typeof scopeSchema>,
): void {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  ) {
    throw new Error('Platform project test completeness scope mismatch');
  }
}

/**
 * Offline projection of caller-supplied project/test expectations and normalized
 * results. The caller must authorize scope, validate provenance and execution,
 * verify the reviewed head, and establish trusted finding associations.
 */
export function assessPlatformProjectTestCompleteness(
  input: unknown,
): PlatformProjectTestCompletenessAssessment {
  const { scope, finding, expectedTests, complete, associations, results } =
    inputSchema.parse(input);

  if (finding.headSha !== scope.headSha) {
    throw new Error('Platform project test completeness scope mismatch');
  }
  for (const association of associations) assertScopeMatch(scope, association);
  for (const result of results) assertScopeMatch(scope, result);

  const sortedExpected = expectedTests
    .flatMap(({ project, testIds }) => testIds.map((testId) => ({ project, testId })))
    .sort((a, b) => a.project.localeCompare(b.project) || a.testId.localeCompare(b.testId));
  const expectedKeys = new Set(
    sortedExpected.map(({ project, testId }) => pairKey(project, testId)),
  );

  let ignoredBuildFailures = 0;
  let ignoredUnverifiedResults = 0;
  const groups = new Map<string, TestResult[]>();
  const unexpected = new Map<string, Pair>();
  for (const result of results) {
    const key = pairKey(result.project, result.testId);
    if (!expectedKeys.has(key)) {
      unexpected.set(key, { project: result.project, testId: result.testId });
      continue;
    }
    if (result.kind === 'build') {
      ignoredBuildFailures += 1;
      continue;
    }
    if (!result.verified) {
      ignoredUnverifiedResults += 1;
      continue;
    }
    const group = groups.get(key) ?? [];
    group.push(result);
    groups.set(key, group);
  }

  const executedTests: Pair[] = [];
  const missingTests: Pair[] = [];
  const skippedTests: Pair[] = [];
  const conflictingTests: Pair[] = [];
  for (const pair of sortedExpected) {
    const key = pairKey(pair.project, pair.testId);
    const group = groups.get(key);
    if (!group?.length) {
      missingTests.push(pair);
      continue;
    }

    const statuses = new Set(group.map(({ status }) => status));
    if (statuses.size > 1) {
      conflictingTests.push(pair);
      continue;
    }
    const status = group[0]!.status;
    if (status === 'skipped') {
      skippedTests.push(pair);
      continue;
    }
    executedTests.push(pair);
  }

  const effectiveComplete =
    complete &&
    missingTests.length === 0 &&
    skippedTests.length === 0 &&
    conflictingTests.length === 0;
  const assessment = assessPlatformMatrixCoverage({
    scope,
    finding,
    expectedProjects: [...new Set(sortedExpected.map(({ project }) => project))],
    complete: effectiveComplete,
    associations: associations.filter(({ project, testId }) =>
      expectedKeys.has(pairKey(project, testId)),
    ),
    results: results.filter(({ project, testId }) => expectedKeys.has(pairKey(project, testId))),
  });
  return {
    ...assessment,
    complete: effectiveComplete,
    expectedTests: sortedExpected,
    executedTests,
    missingTests,
    skippedTests,
    conflictingTests,
    unexpectedTests: [...unexpected.values()].sort(
      (a, b) => a.project.localeCompare(b.project) || a.testId.localeCompare(b.testId),
    ),
    ignoredBuildFailures,
    ignoredUnverifiedResults,
  };
}
