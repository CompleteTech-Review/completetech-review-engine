import {
  reconcileCheckAnnotations,
  type AnnotationScope,
  type ReconciledCheckAnnotations,
} from './check-annotation-ingestion.js';
import { importCleanCodeCi, type CleanCodeCiReport } from './clean-code-ci.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

/** Application identity and tool identity are established by separate trusted sources. */
export interface CleanCodeReplayRun extends AnnotationScope {
  readonly checkRunId: number;
  readonly application: { readonly appId: number };
  readonly toolProvenance: TrustedToolProvenance;
  readonly annotations: unknown;
}

export type CleanCodeReplayResult =
  | {
      readonly status: 'incomplete';
      readonly reports: ReturnType<typeof importCleanCodeCi>['reports'];
      readonly annotations: null;
    }
  | {
      readonly status: 'empty' | 'available';
      readonly reports: ReturnType<typeof importCleanCodeCi>['reports'];
      readonly annotations: readonly ReconciledCheckAnnotations[];
    };

/**
 * Builds an offline CleanCode snapshot from scoped SARIF and known check runs.
 * Callers authenticate the one installation, repository and head, and independently
 * establish each application's and tool's provenance before supplying observations.
 */
export function replayCleanCodeCi(input: {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly reports: readonly CleanCodeCiReport[];
  readonly runs: readonly CleanCodeReplayRun[];
}): CleanCodeReplayResult {
  if (!input || typeof input.complete !== 'boolean' || !Array.isArray(input.runs))
    throw new NormalizationError('invalid_input');
  const imported = importCleanCodeCi({ scope: input.scope, reports: input.reports });
  if (input.runs.length > 100) throw new NormalizationError('size_limit');
  const runs = input.runs.map((run) => {
    if (
      !run ||
      run.installationId !== input.scope.installationId ||
      run.repositoryId !== input.scope.repositoryId ||
      run.headSha !== input.scope.headSha ||
      !Number.isSafeInteger(run.application?.appId) ||
      run.application.appId < 1 ||
      !Number.isSafeInteger(run.checkRunId) ||
      run.checkRunId < 1 ||
      !run.toolProvenance ||
      run.toolProvenance.tier !== 1 ||
      !['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'].includes(
        run.toolProvenance.toolName,
      )
    )
      throw new NormalizationError('invalid_provenance');
    return {
      installationId: run.installationId,
      repositoryId: run.repositoryId,
      headSha: run.headSha,
      annotations: run.annotations,
      provenance: {
        ...run.toolProvenance,
        appId: run.application.appId,
        checkRunId: run.checkRunId,
      },
    };
  });
  if (!input.complete)
    return Object.freeze({ status: 'incomplete', reports: imported.reports, annotations: null });

  const normalizedRuns = reconcileCheckAnnotations({
    scope: input.scope,
    complete: true,
    runs,
    uploads: [],
  });
  const findingKey = (result: {
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly message: string;
    readonly severity: string;
  }) =>
    JSON.stringify([
      result.path,
      result.startLine,
      result.endLine,
      result.message,
      result.severity,
    ]);
  const uploadFindings = new Set(
    imported.reports.flatMap((report) => report.results.map(findingKey)),
  );
  const uploads = imported.reports.map((evidence) => ({
    ...input.scope,
    evidence,
    unrelatedCheckRuns: normalizedRuns
      .filter((run) =>
        run.evidence.results.every((result) => !uploadFindings.has(findingKey(result))),
      )
      .map((run) => run.checkRun),
  }));
  const annotations = reconcileCheckAnnotations({
    scope: input.scope,
    complete: true,
    runs,
    uploads,
  });
  const hasInventory = input.reports.length > 0 || input.runs.length > 0;
  return Object.freeze({
    status: hasInventory ? 'available' : 'empty',
    reports: imported.reports,
    annotations,
  });
}
