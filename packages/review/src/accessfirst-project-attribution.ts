import { z } from 'zod';
import { assessAccessFirstPlaywrightJunit } from './accessfirst-playwright-junit.js';

const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
const projectAttributionSchema = z.strictObject({
  complete: z.boolean(),
  reports: z
    .array(
      z.strictObject({
        reportId: identity,
        project: identity,
        installationId: z.number().int().positive().safe(),
        repositoryId: z.number().int().positive().safe(),
        headSha: z.string().regex(/^[a-f0-9]{40}$/u),
        verified: z.literal(true),
      }),
    )
    .max(200),
});

type JunitInventory = {
  scope: { installationId: number; repositoryId: number; headSha: string };
  reports: Array<{ id: string; cases: Array<{ index: number }> }>;
  associations: Array<{ reportId: string; caseIndex: number }>;
  complete: boolean;
  finding: unknown;
};

export type AccessFirstProjectAttribution = z.infer<typeof projectAttributionSchema>;

/**
 * Evaluates only normalized Playwright evidence attributed to the requested project.
 * The caller must independently verify report ownership and current-head provenance.
 */
export function assessAccessFirstPlaywrightProject(
  input: unknown,
  expectedProjectInput: string,
  attributionInput: unknown,
) {
  const expectedProject = identity.parse(expectedProjectInput);
  // Validate all report scopes, case records, and association shapes before filtering.
  assessAccessFirstPlaywrightJunit(input);
  const inventory = input as JunitInventory;
  const attribution = projectAttributionSchema.parse(attributionInput);
  const reportGroups = groupBy(inventory.reports, (report) => report.id);
  const ownershipGroups = groupBy(attribution.reports, (owner) => owner.reportId);

  for (const owner of attribution.reports) {
    if (!reportGroups.has(owner.reportId)) {
      throw new TypeError('AccessFirst project attribution references an unknown report');
    }
    if (
      owner.installationId !== inventory.scope.installationId ||
      owner.repositoryId !== inventory.scope.repositoryId ||
      owner.headSha !== inventory.scope.headSha
    ) {
      throw new TypeError('AccessFirst project attribution scope mismatch');
    }
  }

  for (const [reportId, reports] of reportGroups) {
    const owners = ownershipGroups.get(reportId) ?? [];
    if (reports.length === 1 && attribution.complete && owners.length !== 1) {
      throw new TypeError('Complete AccessFirst project attribution must identify every report');
    }
  }

  for (const association of inventory.associations) {
    const reports = reportGroups.get(association.reportId);
    if (!reports) {
      throw new TypeError('AccessFirst association references an unknown report');
    }
    if (
      !reports.some((report) =>
        report.cases.some((testCase) => testCase.index === association.caseIndex),
      )
    ) {
      throw new TypeError('AccessFirst association references an unknown case');
    }
  }

  const selectedIds = new Set<string>();
  for (const [reportId, reports] of reportGroups) {
    const owners = ownershipGroups.get(reportId) ?? [];
    if (reports.length === 1 && owners.length === 1 && owners[0]?.project === expectedProject) {
      selectedIds.add(reportId);
    }
  }
  const selectedReports = inventory.reports.filter((report) => selectedIds.has(report.id));
  const selectedAssociations = inventory.associations.filter((association) =>
    selectedIds.has(association.reportId),
  );
  const result = assessAccessFirstPlaywrightJunit({
    ...inventory,
    reports: selectedReports,
    associations: selectedAssociations,
  });

  if (selectedReports.length > 0 || inventory.reports.length === 0) return result;

  const duplicateReportIds = [...reportGroups.values()].some((reports) => reports.length > 1);
  const missingOwnership = [...reportGroups].some(
    ([reportId, reports]) =>
      reports.length === 1 && (ownershipGroups.get(reportId)?.length ?? 0) !== 1,
  );
  const notice = duplicateReportIds
    ? `Playwright CI reports were available, but duplicate report IDs left project attribution ambiguous for ${expectedProject}.`
    : !inventory.complete
      ? `Playwright CI discovery is incomplete; reports from other or unattributed projects were available, so availability for ${expectedProject} is unknown.`
      : !attribution.complete || missingOwnership
        ? `Playwright CI reports were available, but report-to-project attribution for ${expectedProject} is incomplete.`
        : `Playwright CI evidence was available for other projects, but none was attributed to ${expectedProject}.`;
  return Object.freeze({ ...result, card: notice, summary: notice });
}

function groupBy<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key) ?? [];
    group.push(value);
    groups.set(key, group);
  }
  return groups;
}
