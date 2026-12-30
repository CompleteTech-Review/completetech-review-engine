import {
  evaluateReleaseGuardCi,
  type ReleaseGuardCiReport,
  type ReleaseGuardFinding,
  type ReleaseGuardScope,
} from './releaseguard-ci.js';
import { NormalizationError } from './sarif.js';

export type MigrationDirection = 'upgrade' | 'rollback';

export interface ReleaseUpgradePath {
  readonly packageName: string;
  readonly startingRelease: string;
  readonly targetRevision: string;
  readonly direction: MigrationDirection;
  readonly path: string;
}

export interface ReleaseUpgradeReport extends ReleaseGuardCiReport {
  readonly reportId: string;
  readonly packageName: string;
  readonly startingRelease: string;
  readonly targetRevision: string;
  readonly direction: MigrationDirection;
  readonly path: string;
}

export interface ReleaseUpgradeFinding extends ReleaseGuardFinding {
  readonly packageName: string;
  readonly startingRelease: string;
  readonly targetRevision: string;
  readonly direction: MigrationDirection;
}

const MAX_PATHS = 1000;
const MAX_REPORTS = 100;
const MAX_FINDINGS = 2000;
const MAX_TEST_CASES = 20_000;
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const RELEASE_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SHA_RE = /^[a-f0-9]{40}$/;

const invalid = (
  code: 'invalid_input' | 'size_limit' | 'invalid_provenance' | 'invalid_junit' = 'invalid_input',
): never => {
  throw new NormalizationError(code);
};
const key = (path: ReleaseUpgradePath): string =>
  JSON.stringify([path.packageName, path.startingRelease, path.targetRevision, path.direction]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Bind normalized reports to an explicitly inventoried migration path before CI evaluation. */
export function evaluateReleaseUpgradePathTests(input: {
  readonly scope: ReleaseGuardScope;
  readonly complete: boolean;
  readonly paths: readonly ReleaseUpgradePath[];
  readonly reports: readonly ReleaseUpgradeReport[];
  readonly findings: readonly ReleaseUpgradeFinding[];
}) {
  if (
    !isRecord(input) ||
    !isRecord(input.scope) ||
    typeof input.scope.headSha !== 'string' ||
    !SHA_RE.test(input.scope.headSha) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.paths) ||
    input.paths.length > MAX_PATHS ||
    !Array.isArray(input.reports) ||
    input.reports.length > MAX_REPORTS ||
    !Array.isArray(input.findings) ||
    input.findings.length > MAX_FINDINGS
  )
    return invalid();

  const inventory = new Map<string, ReleaseUpgradePath>();
  for (const path of input.paths) {
    if (
      !isRecord(path) ||
      typeof path.packageName !== 'string' ||
      !PACKAGE_RE.test(path.packageName) ||
      typeof path.startingRelease !== 'string' ||
      !RELEASE_RE.test(path.startingRelease) ||
      typeof path.targetRevision !== 'string' ||
      !SHA_RE.test(path.targetRevision) ||
      path.targetRevision !== input.scope.headSha ||
      (path.direction !== 'upgrade' && path.direction !== 'rollback') ||
      typeof path.path !== 'string' ||
      !path.path.length ||
      path.path.length > 4096
    )
      return invalid();
    const pathKey = key(path as unknown as ReleaseUpgradePath);
    if (inventory.has(pathKey)) return invalid();
    inventory.set(pathKey, path as unknown as ReleaseUpgradePath);
  }

  const reportIds = new Set<string>();
  let totalCases = 0;
  for (const report of input.reports) {
    if (
      !isRecord(report) ||
      typeof report.reportId !== 'string' ||
      report.reportId.length < 1 ||
      report.reportId.length > 128 ||
      reportIds.has(report.reportId) ||
      typeof report.packageName !== 'string' ||
      typeof report.startingRelease !== 'string' ||
      typeof report.targetRevision !== 'string' ||
      report.targetRevision !== input.scope.headSha ||
      (report.direction !== 'upgrade' && report.direction !== 'rollback') ||
      typeof report.path !== 'string' ||
      !isRecord(report.report) ||
      !Array.isArray(report.report.testCases)
    )
      return invalid();
    reportIds.add(report.reportId);
    const binding = report as unknown as ReleaseUpgradePath;
    const expected = inventory.get(key(binding));
    if (!expected || expected.path !== report.path) return invalid('invalid_provenance');
    totalCases += report.report.testCases.length;
    if (totalCases > MAX_TEST_CASES) return invalid('size_limit');
  }

  const findings: ReleaseGuardFinding[] = input.findings.map((finding) => {
    if (
      !isRecord(finding) ||
      typeof finding.packageName !== 'string' ||
      typeof finding.startingRelease !== 'string' ||
      typeof finding.targetRevision !== 'string' ||
      (finding.direction !== 'upgrade' && finding.direction !== 'rollback') ||
      !isRecord(finding.test)
    )
      return invalid();
    const expected = inventory.get(key(finding as unknown as ReleaseUpgradePath));
    if (!expected && input.complete) return invalid();
    if (expected && finding.test.path !== expected.path) return invalid('invalid_provenance');
    return {
      evidenceLevel: finding.evidenceLevel as ReleaseGuardFinding['evidenceLevel'],
      test: finding.test as unknown as ReleaseGuardFinding['test'],
    };
  });

  const reports: ReleaseGuardCiReport[] = input.reports.map(
    ({ installationId, repositoryId, headSha, report }) => ({
      installationId,
      repositoryId,
      headSha,
      report,
    }),
  );
  // Validate every report against the trusted repository/head scope even when no
  // finding has a corresponding path binding.
  evaluateReleaseGuardCi({ scope: input.scope, complete: false, reports, findings: [] });
  const evaluated = input.findings.map((finding, index) => {
    const pathKey = key(finding);
    const expected = inventory.get(pathKey);
    const selected = reports
      .map((report, reportIndex) => ({ report, reportIndex, binding: input.reports[reportIndex] }))
      .filter(({ binding }) => binding && key(binding) === pathKey);
    const result = evaluateReleaseGuardCi({
      scope: input.scope,
      complete: input.complete && expected !== undefined,
      reports: selected.map(({ report }) => report),
      findings: [findings[index]!],
    });
    const matches = result.findings[0]?.matches.map((match) => ({
      reportIndex: selected[match.reportIndex]!.reportIndex,
      testIndex: match.testIndex,
    }));
    return {
      evidenceLevel: result.findings[0]!.evidenceLevel,
      matches: matches ?? [],
    };
  });
  const message =
    !input.complete || input.paths.length === 0
      ? 'ReleaseGuard CI evidence availability is unknown.'
      : input.reports.length === 0
        ? 'No ReleaseGuard CI evidence available.'
        : 'ReleaseGuard CI evidence is available.';
  return { card: message, summary: message, findings: evaluated };
}
