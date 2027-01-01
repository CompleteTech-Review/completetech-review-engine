import type { AnnotationScope } from './check-annotation-ingestion.js';
import {
  checkCleanCodeReportCoverageWithArtifacts,
  type CleanCodeCiDelivery,
  type CleanCodeReportCoverage,
} from './clean-code-report-coverage.js';
import { NormalizationError } from './sarif.js';

const TOOLS = ['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'] as const;
type CleanCodeToolName = (typeof TOOLS)[number];

export interface CleanCodeSelectedExecution {
  readonly toolName: CleanCodeToolName;
  readonly executionId: string;
}

export interface CleanCodeExecutionExpectation {
  /** Artifact labels may be reused by different executions. */
  readonly artifactId: string;
  readonly toolName: CleanCodeToolName;
  readonly toolVersion: string;
  readonly executionId: string;
}

export interface CleanCodeExecutionDelivery extends CleanCodeCiDelivery {
  readonly executionId: string;
}

export interface CleanCodeToolRerunSelection extends CleanCodeReportCoverage {
  readonly selectedExecutions: readonly CleanCodeSelectedExecution[];
  readonly admittedReports: readonly {
    readonly toolName: CleanCodeToolName;
    readonly executionId: string;
    readonly artifactId: string;
    readonly report: CleanCodeReportCoverage['reports'][number];
  }[];
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

/**
 * Selects one trusted execution per tool before evaluating artifact coverage.
 * Execution and artifact identities must come from the caller's trusted inventory.
 */
export function selectCleanCodeToolReruns(input: {
  readonly scope: AnnotationScope;
  readonly selectedExecutions: readonly CleanCodeSelectedExecution[];
  readonly expectations: readonly CleanCodeExecutionExpectation[];
  readonly deliveries: readonly CleanCodeExecutionDelivery[];
}): CleanCodeToolRerunSelection {
  if (
    !input ||
    !Array.isArray(input.selectedExecutions) ||
    !Array.isArray(input.expectations) ||
    !Array.isArray(input.deliveries)
  )
    throw new NormalizationError('invalid_input');
  if (
    input.selectedExecutions.length > TOOLS.length ||
    input.expectations.length > 100 ||
    input.deliveries.length > 200
  )
    throw new NormalizationError('size_limit');
  if (
    !input.scope ||
    !Number.isSafeInteger(input.scope.installationId) ||
    input.scope.installationId <= 0 ||
    !Number.isSafeInteger(input.scope.repositoryId) ||
    input.scope.repositoryId <= 0 ||
    !/^[a-f0-9]{40}$/.test(input.scope.headSha)
  )
    throw new NormalizationError('invalid_input');

  const selected = new Map<CleanCodeToolName, string>();
  for (const item of input.selectedExecutions) {
    if (
      !item ||
      !TOOLS.includes(item.toolName) ||
      !validId(item.executionId) ||
      selected.has(item.toolName)
    )
      throw new NormalizationError('invalid_input');
    selected.set(item.toolName, item.executionId);
  }

  const seenExpectations = new Set<string>();
  for (const item of input.expectations) {
    if (
      !item ||
      !TOOLS.includes(item.toolName) ||
      !validId(item.executionId) ||
      !validId(item.artifactId) ||
      typeof item.toolVersion !== 'string' ||
      item.toolVersion.trim().length === 0 ||
      item.toolVersion.length > 128
    )
      throw new NormalizationError('invalid_input');
    const key = `${item.toolName}\0${item.executionId}\0${item.artifactId}`;
    if (seenExpectations.has(key)) throw new NormalizationError('invalid_input');
    seenExpectations.add(key);
  }
  let totalBytes = 0;
  for (const delivery of input.deliveries) {
    if (
      !delivery ||
      !validId(delivery.executionId) ||
      !validId(delivery.artifactId) ||
      !delivery.report
    )
      throw new NormalizationError('invalid_input');
    if (!(delivery.report.content instanceof Uint8Array))
      throw new NormalizationError('invalid_input');
    totalBytes += delivery.report.content.byteLength;
    if (totalBytes > 4 * 1024 * 1024) throw new NormalizationError('size_limit');
  }

  const reports: CleanCodeReportCoverage['reports'][number][] = [];
  const admittedReports: CleanCodeToolRerunSelection['admittedReports'][number][] = [];
  const missingArtifactIds: string[] = [];
  const issues: CleanCodeReportCoverage['issues'][number][] = [];
  let expectedCount = 0;
  let admittedCount = 0;
  let complete = true;

  for (const [toolName, executionId] of selected) {
    const expectations = input.expectations
      .filter((item) => item.toolName === toolName && item.executionId === executionId)
      .sort((left, right) => left.artifactId.localeCompare(right.artifactId))
      .map(({ artifactId, toolVersion }) => ({ artifactId, toolName, toolVersion }));
    const deliveries = input.deliveries
      .filter((item) => item.executionId === executionId)
      .sort((left, right) => left.artifactId.localeCompare(right.artifactId))
      .map(({ artifactId, report }) => ({ artifactId, report }));
    const coverage = checkCleanCodeReportCoverageWithArtifacts({
      scope: input.scope,
      expectations,
      deliveries,
    });
    expectedCount += coverage.expectedCount;
    admittedCount += coverage.admittedCount;
    complete &&= coverage.complete;
    reports.push(...coverage.reports);
    missingArtifactIds.push(...coverage.missingArtifactIds);
    issues.push(...coverage.issues);

    admittedReports.push(
      ...coverage.admittedReports.map(({ artifactId, report }) => ({
        toolName,
        executionId,
        artifactId,
        report,
      })),
    );
  }

  return Object.freeze({
    complete,
    expectedCount,
    admittedCount,
    missingArtifactIds: Object.freeze(missingArtifactIds),
    issues: Object.freeze(issues),
    reports: Object.freeze(reports),
    selectedExecutions: Object.freeze(
      [...selected].map(([toolName, executionId]) => Object.freeze({ toolName, executionId })),
    ),
    admittedReports: Object.freeze(admittedReports.map((item) => Object.freeze(item))),
  });
}
