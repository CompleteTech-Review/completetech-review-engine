import { repositoryRelativePath } from './changed-lines.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

export interface ReleaseGuardScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
export interface ReleaseGuardTestIdentity {
  readonly name: string;
  readonly classname: string;
  readonly path: string;
}
export interface ReleaseGuardFinding {
  readonly evidenceLevel: Level;
  /** A trusted caller explicitly associates this test with this finding. */
  readonly test: ReleaseGuardTestIdentity;
}
export interface ReleaseGuardCiReport extends ReleaseGuardScope {
  readonly report: NormalizedJunit;
}

/**
 * Offline evaluation only. The caller must authorize the scope, attest report
 * provenance and the finding-to-test relationship, and provide a current,
 * complete snapshot. Neither a test name nor a head SHA proves these facts.
 */
export function evaluateReleaseGuardCi(input: {
  readonly scope: ReleaseGuardScope;
  readonly complete: boolean;
  readonly reports: readonly ReleaseGuardCiReport[];
  readonly findings: readonly ReleaseGuardFinding[];
}): {
  readonly card: string;
  readonly summary: string;
  readonly findings: readonly {
    readonly evidenceLevel: Level;
    readonly matches: readonly { readonly reportIndex: number; readonly testIndex: number }[];
  }[];
} {
  const validScope = (scope: ReleaseGuardScope) =>
    scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(scope.headSha);
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000
  )
    throw new NormalizationError('invalid_input');
  let total = 0;
  for (const entry of input.reports) {
    if (
      !entry ||
      !validScope(entry) ||
      entry.installationId !== input.scope.installationId ||
      entry.repositoryId !== input.scope.repositoryId ||
      entry.headSha !== input.scope.headSha
    )
      throw new NormalizationError('invalid_provenance');
    const r = entry.report;
    if (
      !r ||
      r.format !== 'junit-xml' ||
      r.source !== 'test' ||
      r.evidenceLevel !== 'test_reproduced' ||
      (r.tier !== 1 && r.tier !== 2) ||
      r.tool?.name !== 'migration-compatibility-tests' ||
      !Array.isArray(r.testCases)
    )
      throw new NormalizationError('invalid_provenance');
    total += r.testCases.length;
    if (total > 20000) throw new NormalizationError('size_limit');
  }
  const findings = input.findings.map((finding) => {
    if (
      !finding ||
      !['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'].includes(
        finding.evidenceLevel,
      ) ||
      !finding.test ||
      ![finding.test.name, finding.test.classname].every(
        (v) => typeof v === 'string' && v.length > 0 && v.length <= 1024,
      ) ||
      typeof finding.test.path !== 'string'
    )
      throw new NormalizationError('invalid_input');
    if (repositoryRelativePath(finding.test.path, 'invalid_input') !== finding.test.path)
      throw new NormalizationError('invalid_input');
    const candidates: { reportIndex: number; testIndex: number; status: string }[] = [];
    if (input.complete)
      input.reports.forEach(({ report }, reportIndex) =>
        report.testCases.forEach((test, testIndex) => {
          if (
            test.name === finding.test.name &&
            test.classname === finding.test.classname &&
            test.path === finding.test.path
          )
            candidates.push({ reportIndex, testIndex, status: test.status });
        }),
      );
    const match =
      candidates.length === 1 && candidates[0]?.status === 'failed' ? candidates[0] : undefined;
    return {
      evidenceLevel:
        match &&
        (finding.evidenceLevel === 'model_inferred' || finding.evidenceLevel === 'static_tool')
          ? ('test_reproduced' as const)
          : finding.evidenceLevel,
      matches: match ? [{ reportIndex: match.reportIndex, testIndex: match.testIndex }] : [],
    };
  });
  const message = !input.complete
    ? 'ReleaseGuard CI evidence availability is unknown.'
    : input.reports.length === 0
      ? 'No ReleaseGuard CI evidence available.'
      : 'ReleaseGuard CI evidence is available.';
  return { card: message, summary: message, findings };
}
