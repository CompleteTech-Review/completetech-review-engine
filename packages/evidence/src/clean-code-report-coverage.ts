import { importCleanCodeCi, type CleanCodeCiReport } from './clean-code-ci.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import { NormalizationError, type NormalizedSarif } from './sarif.js';
import {
  projectCleanCodeResultLinks,
  type CleanCodeResultAssociation,
  type CleanCodeResultFinding,
  type CleanCodeResultLinksProjection,
} from './clean-code-result-links.js';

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

/** Internal admission snapshot retaining the trusted artifact key for each report. */
export interface CleanCodeKeyedReportCoverage extends CleanCodeReportCoverage {
  /** Frozen scope for which the admitted reports were validated. */
  readonly scope: AnnotationScope;
  readonly admittedReports: readonly {
    readonly artifactId: string;
    readonly report: NormalizedSarif;
  }[];
}

export interface CleanCodeArtifactResultAssociation {
  readonly findingId: string;
  readonly artifactId: string;
  readonly resultIndex: number;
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
  const { admittedReports, scope, ...coverage } = checkCleanCodeReportCoverageWithArtifacts(input);
  void admittedReports;
  void scope;
  return Object.freeze(coverage);
}

/** Performs coverage validation once and retains artifact identity for internal projection. */
export function checkCleanCodeReportCoverageWithArtifacts(input: {
  readonly scope: AnnotationScope;
  readonly expectations: readonly CleanCodeCiExpectation[];
  readonly deliveries: readonly CleanCodeCiDelivery[];
}): CleanCodeKeyedReportCoverage {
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

  const admitted: { artifactId: string; report: CleanCodeCiReport }[] = [];
  const covered = new Set<string>();
  for (const [artifactId, reports] of eligible) {
    if (reports.length !== 1) {
      issues.push(Object.freeze({ code: 'duplicate', artifactId }));
      continue;
    }
    covered.add(artifactId);
    admitted.push({ artifactId, report: reports[0]! });
  }
  const missingArtifactIds = [...expected.keys()].filter((artifactId) => !covered.has(artifactId));
  const imported = importCleanCodeCi({
    scope: input.scope,
    reports: admitted.map(({ report }) => report),
  });
  const admittedReports = admitted.map(({ artifactId }, index) => ({
    artifactId,
    report: imported.reports[index]!,
  }));
  return Object.freeze({
    scope: Object.freeze({ ...input.scope }),
    complete:
      missingArtifactIds.length === 0 &&
      !issues.some((issue) => issue.code === 'duplicate' || issue.code === 'unexpected'),
    expectedCount: expected.size,
    admittedCount: covered.size,
    missingArtifactIds: Object.freeze(missingArtifactIds),
    issues: Object.freeze(issues),
    reports: imported.reports,
    admittedReports: Object.freeze(admittedReports.map((item) => Object.freeze(item))),
  });
}

/** Projects only uniquely admitted artifact results using explicit artifact keyed links. */
export function projectCleanCodeArtifactResultLinks<T extends CleanCodeResultFinding>(input: {
  readonly scope: AnnotationScope;
  readonly coverage: CleanCodeKeyedReportCoverage;
  readonly findings: readonly T[];
  readonly associations: readonly CleanCodeArtifactResultAssociation[];
}): CleanCodeResultLinksProjection<T> {
  if (!input || !input.coverage || !Array.isArray(input.associations))
    throw new NormalizationError('invalid_input');
  if (!validScope(input.scope)) throw new NormalizationError('invalid_input');
  if (
    !validScope(input.coverage.scope) ||
    input.coverage.scope.installationId !== input.scope.installationId ||
    input.coverage.scope.repositoryId !== input.scope.repositoryId ||
    input.coverage.scope.headSha !== input.scope.headSha
  )
    throw new NormalizationError('invalid_provenance');
  const admittedIds = new Set(input.coverage.admittedReports.map((item) => item.artifactId));
  for (const association of input.associations) {
    if (!association || !admittedIds.has(association.artifactId))
      throw new NormalizationError('invalid_input');
  }
  const associations: CleanCodeResultAssociation[] = input.associations.map((item) => ({
    findingId: item.findingId,
    reportId: item.artifactId,
    resultIndex: item.resultIndex,
  }));
  return projectCleanCodeResultLinks({
    scope: input.scope,
    complete: input.coverage.complete,
    reports: input.coverage.admittedReports.map(({ artifactId, report }) => ({
      ...input.scope,
      reportId: artifactId,
      evidence: report,
    })),
    findings: input.findings,
    associations,
  });
}
