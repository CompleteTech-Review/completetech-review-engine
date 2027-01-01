import { z } from 'zod';
import {
  assessPlatformMatrixCoverage,
  type PlatformMatrixCoverageAssessment,
} from './platform-matrix-coverage.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = (max: number) =>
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
const selectionSchema = scopeSchema.extend({
  project: id(200),
  testId: id(512),
  attemptId: id(200),
});
const resultSchema = selectionSchema.extend({
  title: id(512),
  kind: z.enum(['test', 'build']),
  status: z.enum(['passed', 'failed', 'skipped', 'inconclusive']),
  verified: z.boolean(),
  evidenceRef: id(200),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.unknown(),
  expectedProjects: z.array(id(200)).min(1).max(100),
  complete: z.boolean(),
  authorizedAttempts: z.array(selectionSchema).max(1000),
  associations: z.array(z.unknown()).max(1000),
  results: z.array(resultSchema).max(1000),
});

type Selection = z.infer<typeof selectionSchema>;
type SelectedResult = z.infer<typeof resultSchema>;

export interface PlatformMatrixAttemptSelection {
  coverage: PlatformMatrixCoverageAssessment;
  selectedResults: SelectedResult[];
  missingSelectedResults: Selection[];
}

function key(selection: Pick<Selection, 'project' | 'testId' | 'attemptId'>): string {
  return JSON.stringify([selection.project, selection.testId, selection.attemptId]);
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
    throw new Error('Platform matrix attempt selection scope mismatch');
  }
}

/**
 * Selects normalized results from explicitly authorized project/test attempt IDs,
 * then delegates coverage and evidence attribution to the existing matrix assessor.
 * Authorization, CI provenance, head freshness, and association trust remain caller duties.
 */
export function selectPlatformMatrixAttempts(input: unknown): PlatformMatrixAttemptSelection {
  const parsed = inputSchema.parse(input);
  const { scope, authorizedAttempts, results } = parsed;
  for (const attempt of authorizedAttempts) assertScopeMatch(scope, attempt);
  for (const result of results) assertScopeMatch(scope, result);

  const authorized = new Map<string, Selection>();
  const authorizedTests = new Set<string>();
  for (const attempt of authorizedAttempts) {
    const attemptKey = key(attempt);
    const testKey = JSON.stringify([attempt.project, attempt.testId]);
    if (authorized.has(attemptKey) || authorizedTests.has(testKey)) {
      throw new Error('Platform matrix attempt selection contains duplicate authorization');
    }
    authorized.set(attemptKey, attempt);
    authorizedTests.add(testKey);
  }

  const observed = new Set<string>();
  const selectedResults = results.filter((result) => {
    const attemptKey = key(result);
    if (!authorized.has(attemptKey)) return false;
    observed.add(attemptKey);
    return true;
  });
  const missingSelectedResults = [...authorized.entries()]
    .filter(([attemptKey]) => !observed.has(attemptKey))
    .map(([, attempt]) => attempt)
    .sort((a, b) => a.project.localeCompare(b.project) || a.testId.localeCompare(b.testId));

  const coverageResults = selectedResults.map(({ attemptId: _attemptId, ...result }) => result);
  const coverage = assessPlatformMatrixCoverage({
    scope,
    finding: parsed.finding,
    expectedProjects: parsed.expectedProjects,
    complete: parsed.complete && missingSelectedResults.length === 0,
    associations: parsed.associations,
    results: coverageResults,
  });

  return { coverage, selectedResults, missingSelectedResults };
}
