import { NormalizationError } from './sarif.js';
import {
  evaluateReleasePlatformTestBinding,
  type ReleasePlatformTestFinding,
  type ReleasePlatformTestReport,
} from './release-platform-test-binding.js';
import type { ReleaseGuardScope } from './releaseguard-ci.js';

/** A report artifact whose directed upgrade path was independently attested. */
export interface ReleasePlatformUpgradePathReport extends ReleasePlatformTestReport {
  readonly sourceRelease: string;
  readonly destinationRelease: string;
}

/** A finding with an independently attested expected directed upgrade path. */
export interface ReleasePlatformUpgradePathFinding extends ReleasePlatformTestFinding {
  readonly sourceRelease: string;
  readonly destinationRelease: string;
}

const validIdentity = (value: unknown) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  /^[A-Za-z0-9][A-Za-z0-9._+:/-]*$/.test(value);

/**
 * Composes offline ReleaseGuard evidence by exact directed release transition.
 * Release identities and artifact provenance must be supplied by a trusted caller.
 */
export function evaluateReleasePlatformUpgradePaths(input: {
  readonly scope: ReleaseGuardScope;
  readonly complete: boolean;
  readonly reports: readonly ReleasePlatformUpgradePathReport[];
  readonly findings: readonly ReleasePlatformUpgradePathFinding[];
}) {
  if (
    !input ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000
  )
    throw new NormalizationError('invalid_input');

  // Run the base validator over the complete inventory, including records that
  // no finding will select, so stale or malformed evidence cannot hide off-path.
  const baseline = evaluateReleasePlatformTestBinding({
    scope: input.scope,
    complete: input.complete,
    reports: input.reports,
    findings: [],
  });
  void baseline;

  const artifactOwners = new Map<string, string>();
  for (const report of input.reports) {
    if (
      !report ||
      !validIdentity(report.sourceRelease) ||
      !validIdentity(report.destinationRelease)
    )
      throw new NormalizationError('invalid_input');
    const owner = JSON.stringify([
      report.platform,
      report.sourceRelease,
      report.destinationRelease,
    ]);
    const prior = artifactOwners.get(report.artifactId);
    if (prior !== undefined && prior !== owner) throw new NormalizationError('invalid_provenance');
    artifactOwners.set(report.artifactId, owner);
  }

  return {
    card: baseline.card,
    summary: baseline.summary,
    findings: input.findings.map((finding) => {
      if (
        !finding ||
        !validIdentity(finding.sourceRelease) ||
        !validIdentity(finding.destinationRelease)
      )
        throw new NormalizationError('invalid_input');
      const selected: { originalIndex: number; report: ReleasePlatformUpgradePathReport }[] = [];
      input.reports.forEach((report, originalIndex) => {
        if (
          report.platform === finding.expectedPlatform &&
          report.sourceRelease === finding.sourceRelease &&
          report.destinationRelease === finding.destinationRelease
        )
          selected.push({ originalIndex, report });
      });
      const evaluated = evaluateReleasePlatformTestBinding({
        scope: input.scope,
        complete: input.complete,
        reports: selected.map(({ report }) => report as ReleasePlatformTestReport),
        findings: [finding as ReleasePlatformTestFinding],
      }).findings[0];
      if (!evaluated) throw new NormalizationError('invalid_input');
      return {
        evidenceLevel: evaluated.evidenceLevel,
        matches: evaluated.matches.map(({ reportIndex, testIndex }) => ({
          reportIndex: selected[reportIndex]!.originalIndex,
          testIndex,
        })),
      };
    }),
  };
}
