import { NormalizationError } from './sarif.js';
import {
  evaluateReleaseGuardCi,
  type ReleaseGuardCiReport,
  type ReleaseGuardFinding,
  type ReleaseGuardScope,
} from './releaseguard-ci.js';

/** A normalized report with trusted platform and artifact ownership assertions. */
export interface ReleasePlatformTestReport extends ReleaseGuardCiReport {
  /** Opaque identity for the uploaded artifact, stable across its report records. */
  readonly artifactId: string;
  /** Independently verified runner platform identity. */
  readonly platform: string;
}

export interface ReleasePlatformTestFinding extends ReleaseGuardFinding {
  /** Platform on which this finding's compatibility test is expected to run. */
  readonly expectedPlatform: string;
}

const validLabel = (value: unknown, max: number) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value);

/**
 * Binds compatibility test evidence to a finding's expected platform before
 * delegating result and evidence-level policy to evaluateReleaseGuardCi.
 * Platform and artifact assertions must come from a trusted caller.
 */
export function evaluateReleasePlatformTestBinding(input: {
  readonly scope: ReleaseGuardScope;
  readonly complete: boolean;
  readonly reports: readonly ReleasePlatformTestReport[];
  readonly findings: readonly ReleasePlatformTestFinding[];
}) {
  if (
    !input ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000
  )
    throw new NormalizationError('invalid_input');

  // Validate every scope and normalized report up front, including reports that
  // will not be selected by any finding.
  const baseline = evaluateReleaseGuardCi({
    scope: input.scope,
    complete: input.complete,
    reports: input.reports,
    findings: [],
  });

  const artifactOwners = new Map<string, string>();
  for (const report of input.reports) {
    if (!report || !validLabel(report.artifactId, 256) || !validLabel(report.platform, 128))
      throw new NormalizationError('invalid_input');
    const owner = artifactOwners.get(report.artifactId);
    if (owner !== undefined && owner !== report.platform)
      throw new NormalizationError('invalid_provenance');
    artifactOwners.set(report.artifactId, report.platform);
  }

  const findings = input.findings.map((finding) => {
    if (!finding || !validLabel(finding.expectedPlatform, 128))
      throw new NormalizationError('invalid_input');
    const selected: { originalIndex: number; report: ReleaseGuardCiReport }[] = [];
    input.reports.forEach((report, originalIndex) => {
      if (report.platform === finding.expectedPlatform) selected.push({ originalIndex, report });
    });
    const evaluated = evaluateReleaseGuardCi({
      scope: input.scope,
      complete: input.complete,
      reports: selected.map(({ report }) => report),
      findings: [finding],
    }).findings[0];
    if (!evaluated) throw new NormalizationError('invalid_input');
    return {
      evidenceLevel: evaluated.evidenceLevel,
      matches: evaluated.matches.map(({ reportIndex, testIndex }) => ({
        reportIndex: selected[reportIndex]!.originalIndex,
        testIndex,
      })),
    };
  });
  return { card: baseline.card, summary: baseline.summary, findings };
}
