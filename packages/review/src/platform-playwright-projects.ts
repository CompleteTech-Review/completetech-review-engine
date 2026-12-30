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

type ProjectResult = z.infer<typeof resultSchema>;
type TestStatus = ProjectResult['status'];

export interface RepeatedPlaywrightResult {
  project: string;
  testId: string;
  count: number;
  statuses: TestStatus[];
  conflict: boolean;
}

export interface PlatformPlaywrightProjectsAssessment {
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
  repeatedResults: RepeatedPlaywrightResult[];
  ignoredUnverifiedResults: number;
}

const testKey = (project: string, testId: string) => JSON.stringify([project, testId]);

function assertScopeMatch(
  scope: z.infer<typeof scopeSchema>,
  item: z.infer<typeof scopeSchema>,
): void {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  ) {
    throw new Error('Platform Playwright projects scope mismatch');
  }
}

/**
 * Offline projection of sanitized Playwright project outcomes. It binds verified
 * results to a trusted expected project list and independently verified test to
 * finding associations before passing evidence to PlatformScout assessment.
 * Callers remain responsible for authorizing scope, trust, freshness and
 * completeness; this helper does not launch browsers or ingest CI data.
 */
export function assessPlatformPlaywrightProjects(
  input: unknown,
): PlatformPlaywrightProjectsAssessment {
  const { scope, finding, expectedProjects, complete, associations, results } =
    inputSchema.parse(input);

  if (finding.headSha !== scope.headSha) {
    throw new Error('Platform Playwright projects scope mismatch');
  }
  for (const item of [...associations, ...results]) assertScopeMatch(scope, item);

  const expectedSet = new Set(expectedProjects);
  const sortedExpected = [...expectedProjects].sort();
  const associationsByTest = new Map<string, Set<string>>();
  for (const association of associations) {
    if (!association.verified || !expectedSet.has(association.project)) continue;
    const key = testKey(association.project, association.testId);
    let findingIds = associationsByTest.get(key);
    if (!findingIds) {
      findingIds = new Set<string>();
      associationsByTest.set(key, findingIds);
    }
    findingIds.add(association.findingId);
  }

  const resultsByProject = new Map<string, ProjectResult[]>();
  const resultsByTest = new Map<string, ProjectResult[]>();
  const unexpected = new Set<string>();
  let ignoredUnverifiedResults = 0;
  for (const result of results) {
    if (!expectedSet.has(result.project)) {
      unexpected.add(result.project);
      continue;
    }
    if (!result.verified) {
      ignoredUnverifiedResults += 1;
      continue;
    }
    const projectResults = resultsByProject.get(result.project) ?? [];
    projectResults.push(result);
    resultsByProject.set(result.project, projectResults);
    const key = testKey(result.project, result.testId);
    const group = resultsByTest.get(key) ?? [];
    group.push(result);
    resultsByTest.set(key, group);
  }

  const executedProjects: string[] = [];
  const missingProjects: string[] = [];
  const skippedProjects: string[] = [];
  for (const project of sortedExpected) {
    const observed = resultsByProject.get(project) ?? [];
    if (observed.length === 0) missingProjects.push(project);
    else if (observed.every((result) => result.status === 'skipped')) skippedProjects.push(project);
    else executedProjects.push(project);
  }

  const repeatedResults: RepeatedPlaywrightResult[] = [];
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

  for (const [key, group] of resultsByTest) {
    const first = group[0]!;
    const statuses = [...new Set(group.map((result) => result.status))].sort();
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
    const findingIds = associationsByTest.get(key);
    if (!findingIds) continue;
    const outcome: 'reproduced' | 'passed' | 'inconclusive' = conflict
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
          tool: 'playwright-browser-projects',
          tier: 1,
          outcome,
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: result.evidenceRef,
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
    unexpectedProjects: [...unexpected].sort(),
    repeatedResults,
    ignoredUnverifiedResults,
  };
}
