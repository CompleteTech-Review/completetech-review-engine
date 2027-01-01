import { z } from 'zod';
import { assessAccessFirstPlaywrightProject } from './accessfirst-project-attribution.js';

const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim() === value);
const attemptSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
  testId: identity,
  project: identity,
  attemptId: identity,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: identity,
  reportId: identity,
  caseIndex: z.number().int().nonnegative().safe(),
});
const attemptsSchema = z.array(attemptSchema).max(2000);

type Attempt = z.infer<typeof attemptSchema>;
type Report = {
  id: string;
  cases: Array<{ index: number; outcome: 'failed' | 'passed' | 'skipped' }>;
};
type Normalized = {
  scope: { installationId: number; repositoryId: number; headSha: string };
  complete: boolean;
  reports: Report[];
  associations: Array<{ reportId: string; caseIndex: number }>;
};

/** Selects caller-attested final retry cases before project evidence assessment. */
export function assessAccessFirstPlaywrightProjectRetries(
  input: unknown,
  expectedProject: string,
  attribution: unknown,
) {
  if (!input || typeof input !== 'object' || !('inventory' in input) || !('attempts' in input)) {
    throw new TypeError('Invalid AccessFirst retry inventory');
  }
  const normalized = input.inventory;
  // Delegate full normalized inventory and ownership validation before selection.
  assessAccessFirstPlaywrightProject(normalized, expectedProject, attribution);
  const attempts = attemptsSchema.parse(input.attempts);
  const inventory = normalized as Normalized;
  const reportCounts = countBy(inventory.reports.map((report) => report.id));
  const reportById = new Map(inventory.reports.map((report) => [report.id, report]));
  const ownership = parseOwners(attribution);

  for (const attempt of attempts) {
    if (
      attempt.installationId !== inventory.scope.installationId ||
      attempt.repositoryId !== inventory.scope.repositoryId ||
      attempt.headSha !== inventory.scope.headSha
    )
      throw new TypeError('AccessFirst retry attempt scope mismatch');
    if (reportCounts.get(attempt.reportId) !== 1) {
      if (attempt.attemptId === attempt.finalAttemptId && !reportCounts.has(attempt.reportId))
        return incompleteResult(inventory, expectedProject, attribution);
      throw new TypeError('AccessFirst retry attempt references an ambiguous report');
    }
    const owners = ownership.get(attempt.reportId) ?? [];
    if (owners.length !== 1) throw new TypeError('AccessFirst retry report ownership is ambiguous');
    if (owners[0]?.project !== attempt.project)
      throw new TypeError('AccessFirst retry project does not own its report');
    const report = reportById.get(attempt.reportId)!;
    if (!report.cases.some((testCase) => testCase.index === attempt.caseIndex)) {
      // A missing final report/case is incomplete evidence, never confirmed absence.
      if (attempt.attemptId === attempt.finalAttemptId)
        return incompleteResult(inventory, expectedProject, attribution);
      throw new TypeError('AccessFirst retry attempt references an unknown case');
    }
  }

  const groups = groupBy(attempts, (attempt) => JSON.stringify([attempt.project, attempt.testId]));
  const finals: Attempt[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const numbers = new Set<number>();
    const ids = new Set<string>();
    if (group.length !== first.attemptCount)
      throw new TypeError('Incomplete AccessFirst retry inventory');
    for (const attempt of group) {
      if (
        attempt.attemptCount !== first.attemptCount ||
        attempt.finalAttemptId !== first.finalAttemptId
      )
        throw new TypeError('Inconsistent AccessFirst final attempt marker');
      if (numbers.has(attempt.attemptNumber) || ids.has(attempt.attemptId))
        throw new TypeError('Duplicate AccessFirst attempt identity');
      numbers.add(attempt.attemptNumber);
      ids.add(attempt.attemptId);
    }
    for (let number = 1; number <= first.attemptCount; number++)
      if (!numbers.has(number)) throw new TypeError('Incomplete AccessFirst retry inventory');
    const final = group.find((attempt) => attempt.attemptId === first.finalAttemptId);
    if (!final || final.attemptNumber !== first.attemptCount)
      throw new TypeError('Missing or inconsistent AccessFirst final attempt');
    if (final.project === expectedProject) finals.push(final);
  }

  const finalRefs = new Set(finals.map((item) => `${item.reportId}\0${item.caseIndex}`));
  const selectedReports = inventory.reports.flatMap((report) => {
    const selected = report.cases.filter((item) => finalRefs.has(`${report.id}\0${item.index}`));
    return selected.length ? [{ ...report, cases: selected }] : [];
  });
  const selected = {
    ...inventory,
    reports: selectedReports,
    associations: inventory.associations.filter((item) =>
      finalRefs.has(`${item.reportId}\0${item.caseIndex}`),
    ),
  };
  const selectedIds = new Set(selectedReports.map((report) => report.id));
  const selectedAttribution = {
    ...(attribution as Record<string, unknown>),
    reports: (attribution as { reports: Array<{ reportId: string }> }).reports.filter((owner) =>
      selectedIds.has(owner.reportId),
    ),
  };
  const result = assessAccessFirstPlaywrightProject(selected, expectedProject, selectedAttribution);
  if (finals.length > 0 || attempts.length === 0) return result;
  const message = inventory.complete
    ? `Playwright retry inventory contains no final attempt for ${expectedProject}.`
    : `Playwright retry inventory is incomplete; final-attempt availability for ${expectedProject} is unknown.`;
  return Object.freeze({ ...result, card: message, summary: message });
}

function incompleteResult(inventory: Normalized, project: string, _attribution: unknown) {
  const result = assessAccessFirstPlaywrightProject(
    { ...inventory, complete: false, reports: [], associations: [] },
    project,
    { complete: false, reports: [] },
  );
  const message = 'Playwright retry evidence is incomplete; the final report or case is missing.';
  return Object.freeze({ ...result, card: message, summary: message });
}

function parseOwners(value: unknown): Map<string, Array<{ project: string }>> {
  if (!value || typeof value !== 'object' || !('reports' in value) || !Array.isArray(value.reports))
    throw new TypeError('Invalid AccessFirst project ownership inventory');
  return groupBy(
    value.reports as Array<{ reportId: string; project: string }>,
    (owner) => owner.reportId,
  );
}
function countBy(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}
function groupBy<T>(values: readonly T[], keyOf: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values)
    groups.set(keyOf(value), [...(groups.get(keyOf(value)) ?? []), value]);
  return groups;
}
