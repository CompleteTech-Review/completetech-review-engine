import { importCleanCodeCi, type CleanCodeCiReport } from './clean-code-ci.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import { NormalizationError, type NormalizedSarif } from './sarif.js';

const TOOLS = ['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'] as const;
const MAX_ARTIFACTS = 100;
const MAX_DELIVERIES = 200;
const MAX_BYTES = 4 * 1024 * 1024;

export interface CleanCodeCiExpectation {
  /** Stable artifact identity supplied by the trusted CI inventory. */
  readonly artifactId: string;
  readonly toolName: (typeof TOOLS)[number];
  readonly toolVersion: string;
}

export interface CleanCodeCiDelivery {
  readonly artifactId: string;
  readonly report: CleanCodeCiReport;
}

export interface CleanCodeCoverageIssue {
  readonly code: 'duplicate' | 'unexpected' | 'mismatched';
  readonly artifactId: string;
}

export interface CleanCodeReportCoverage {
  readonly complete: boolean;
  readonly expectedCount: number;
  readonly admittedCount: number;
  readonly missingArtifactIds: readonly string[];
  readonly issues: readonly CleanCodeCoverageIssue[];
  readonly reports: readonly NormalizedSarif[];
}

const validScope = (scope: AnnotationScope) =>
  scope &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/.test(scope.headSha);

const validArtifactId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

/**
 * Compares deliveries with a caller-authenticated, bounded artifact inventory before
 * forwarding only uniquely matched reports to the existing CleanCode SARIF importer.
 */
export function checkCleanCodeReportCoverage(input: {
  readonly scope: AnnotationScope;
  readonly expectations: readonly CleanCodeCiExpectation[];
  readonly deliveries: readonly CleanCodeCiDelivery[];
}): CleanCodeReportCoverage {
  if (
    !input ||
    !validScope(input.scope) ||
    !Array.isArray(input.expectations) ||
    !Array.isArray(input.deliveries)
  )
    throw new NormalizationError('invalid_input');
  if (input.expectations.length > MAX_ARTIFACTS || input.deliveries.length > MAX_DELIVERIES)
    throw new NormalizationError('size_limit');

  const expected = new Map<string, CleanCodeCiExpectation>();
  for (const item of input.expectations) {
    if (
      !item ||
      !validArtifactId(item.artifactId) ||
      expected.has(item.artifactId) ||
      !TOOLS.includes(item.toolName) ||
      typeof item.toolVersion !== 'string' ||
      item.toolVersion.trim().length === 0 ||
      item.toolVersion.length > 128
    )
      throw new NormalizationError('invalid_input');
    expected.set(item.artifactId, item);
  }

  let bytes = 0;
  const eligible = new Map<string, CleanCodeCiReport[]>();
  const issues: CleanCodeCoverageIssue[] = [];
  for (const delivery of input.deliveries) {
    if (!delivery || !validArtifactId(delivery.artifactId) || !delivery.report)
      throw new NormalizationError('invalid_input');
    const report = delivery.report;
    if (!(report.content instanceof Uint8Array)) throw new NormalizationError('invalid_input');
    bytes += report.content.byteLength;
    if (bytes > MAX_BYTES) throw new NormalizationError('size_limit');

    const expectation = expected.get(delivery.artifactId);
    if (!expectation) {
      issues.push(Object.freeze({ code: 'unexpected', artifactId: delivery.artifactId }));
      continue;
    }
    const matches =
      validScope(report) &&
      report.installationId === input.scope.installationId &&
      report.repositoryId === input.scope.repositoryId &&
      report.headSha === input.scope.headSha &&
      report.provenance?.toolName === expectation.toolName &&
      report.provenance?.toolVersion === expectation.toolVersion &&
      report.provenance?.tier === 1;
    if (!matches) {
      issues.push(Object.freeze({ code: 'mismatched', artifactId: delivery.artifactId }));
      continue;
    }
    const group = eligible.get(delivery.artifactId) ?? [];
    group.push(report);
    eligible.set(delivery.artifactId, group);
  }

  const admitted: CleanCodeCiReport[] = [];
  const covered = new Set<string>();
  for (const [artifactId, reports] of eligible) {
    if (reports.length !== 1) {
      issues.push(Object.freeze({ code: 'duplicate', artifactId }));
      continue;
    }
    covered.add(artifactId);
    admitted.push(reports[0]!);
  }
  const missingArtifactIds = [...expected.keys()].filter((artifactId) => !covered.has(artifactId));
  const imported = importCleanCodeCi({ scope: input.scope, reports: admitted });
  return Object.freeze({
    complete:
      missingArtifactIds.length === 0 &&
      !issues.some((issue) => issue.code === 'duplicate' || issue.code === 'unexpected'),
    expectedCount: expected.size,
    admittedCount: covered.size,
    missingArtifactIds: Object.freeze(missingArtifactIds),
    issues: Object.freeze(issues),
    reports: imported.reports,
  });
}
