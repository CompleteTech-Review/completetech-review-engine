import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPlatformScoutEvidence } from './platform-scout-evidence.js';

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
  expectedProjects: z
    .array(nonBlankId(200))
    .min(1)
    .max(100)
    .refine((projects) => new Set(projects).size === projects.length, {
      message: 'expectedProjects must be distinct',
    }),
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  results: z.array(resultSchema).max(1000),
});

type MatrixResult = z.infer<typeof resultSchema>;
type TestStatus = MatrixResult['status'];

export interface RepeatedProjectResult {
  project: string;
  testId: string;
  count: number;
  statuses: TestStatus[];
  conflict: boolean;
}

export interface PlatformMatrixCoverageAssessment {
  evidenceLevel: ReturnType<typeof assessPlatformScoutEvidence>['evidenceLevel'];
  evidenceRefs: string[];
  card: string;
  summary: string;
  complete: boolean;
  expectedProjects: string[];
  executedProjects: string[];
  missingProjects: string[];
  skippedProjects: string[];
  unexpectedProjects: string[];
  repeatedResults: RepeatedProjectResult[];
  ignoredBuildFailures: number;
  ignoredUnverifiedResults: number;
}

function associationKey(project: string, testId: string): string {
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
    throw new Error('Platform matrix coverage scope mismatch');
  }
}

/**
 * Offline projection that binds normalized Playwright browser project results
 * to a caller-supplied expected project matrix and independent test-to-finding
 * associations before invoking `assessPlatformScoutEvidence`.
 *
 * The caller must authorize the scope, verify provenance, current head,
 * execution authenticity, snapshot completeness, and each association.
 */
export function assessPlatformMatrixCoverage(input: unknown): PlatformMatrixCoverageAssessment {
  const { scope, finding, expectedProjects, complete, associations, results } =
    inputSchema.parse(input);

  if (finding.headSha !== scope.headSha) {
    throw new Error('Platform matrix coverage scope mismatch');
  }
  for (const association of associations) {
    assertScopeMatch(scope, association);
  }
  for (const result of results) {
    assertScopeMatch(scope, result);
  }

  const expectedSet = new Set(expectedProjects);
  const sortedExpected = [...expectedProjects].sort();

  const verifiedFindingsByTest = new Map<string, Set<string>>();
  for (const association of associations) {
    if (
      !association.verified ||
      association.findingId !== finding.id ||
      !expectedSet.has(association.project)
    ) {
      continue;
    }
    const key = associationKey(association.project, association.testId);
    let findingIds = verifiedFindingsByTest.get(key);
    if (!findingIds) {
      findingIds = new Set<string>();
      verifiedFindingsByTest.set(key, findingIds);
    }
    findingIds.add(association.findingId);
  }

  let ignoredBuildFailures = 0;
  let ignoredUnverifiedResults = 0;
  const unexpectedSet = new Set<string>();
  const verifiedTestsByProject = new Map<string, MatrixResult[]>();
  const groupedTests = new Map<string, MatrixResult[]>();

  for (const result of results) {
    if (!expectedSet.has(result.project)) {
      unexpectedSet.add(result.project);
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

    let projectResults = verifiedTestsByProject.get(result.project);
    if (!projectResults) {
      projectResults = [];
      verifiedTestsByProject.set(result.project, projectResults);
    }
    projectResults.push(result);

    const key = associationKey(result.project, result.testId);
    let group = groupedTests.get(key);
    if (!group) {
      group = [];
      groupedTests.set(key, group);
    }
    group.push(result);
  }

  const executedProjects: string[] = [];
  const missingProjects: string[] = [];
  const skippedProjects: string[] = [];

  for (const project of sortedExpected) {
    const projectResults = verifiedTestsByProject.get(project) ?? [];
    if (projectResults.length === 0) {
      missingProjects.push(project);
    } else if (projectResults.every((result) => result.status === 'skipped')) {
      skippedProjects.push(project);
    } else {
      executedProjects.push(project);
    }
  }

  const repeatedResults: RepeatedProjectResult[] = [];
  const evidence: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    tool: 'playwright-browser-projects';
    tier: 1;
    outcome: 'reproduced' | 'passed' | 'inconclusive';
    source: 'test';
    evidenceLevel: 'test_reproduced';
    evidenceRef: string;
  }> = [];

  for (const [key, group] of groupedTests.entries()) {
    const first = group[0]!;
    const statuses = [...new Set(group.map((entry) => entry.status))].sort();
    const conflict = statuses.length > 1;
    if (group.length > 1) {
      repeatedResults.push({
        project: first.project,
        testId: first.testId,
        count: group.length,
        statuses,
        conflict,
      });
    }

    const findingIds = verifiedFindingsByTest.get(key);
    if (!findingIds) {
      continue;
    }

    const outcome: 'reproduced' | 'passed' | 'inconclusive' = conflict
      ? 'inconclusive'
      : first.status === 'failed'
        ? 'reproduced'
        : first.status === 'passed'
          ? 'passed'
          : 'inconclusive';

    for (const findingId of findingIds) {
      for (const entry of group) {
        evidence.push({
          installationId: scope.installationId,
          repositoryId: scope.repositoryId,
          headSha: scope.headSha,
          findingId,
          tool: 'playwright-browser-projects',
          tier: 1,
          outcome,
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: entry.evidenceRef,
        });
      }
    }
  }

  repeatedResults.sort(
    (a, b) => a.project.localeCompare(b.project) || a.testId.localeCompare(b.testId),
  );

  const effectiveComplete =
    complete && missingProjects.length === 0 && skippedProjects.length === 0;
  const assessment = assessPlatformScoutEvidence({
    scope,
    finding,
    complete: effectiveComplete,
    evidence,
  });

  return {
    ...assessment,
    complete: effectiveComplete,
    expectedProjects: sortedExpected,
    executedProjects,
    missingProjects,
    skippedProjects,
    unexpectedProjects: [...unexpectedSet].sort(),
    repeatedResults,
    ignoredBuildFailures,
    ignoredUnverifiedResults,
  };
}
