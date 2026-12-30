import {
  matchChange,
  indexChangedLines,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import {
  reconcileCheckAnnotations,
  type CheckAnnotationSnapshot,
} from './check-annotation-ingestion.js';
import { NormalizationError } from './sarif.js';

export interface FrontendBuildRunSelection {
  readonly appId: number;
  readonly checkRunId: number;
}

export interface FrontendBuildDiagnostic extends FrontendBuildRunSelection {
  readonly ruleId: string;
  readonly message: string;
  readonly severity: 'high' | 'medium' | 'low' | 'info';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly change: ChangeMatch;
  readonly evidenceLevel: 'static_tool';
}

export interface FrontendBuildAnnotationProjection {
  readonly diagnostics: readonly FrontendBuildDiagnostic[];
  readonly unresolvedCount: number;
  readonly card: string;
  readonly summary: string;
}

/**
 * Projects annotations from caller-selected build checks. The caller establishes the
 * authorized repository, head, app/run selection and coverage state before invoking it.
 */
export function projectFrontendBuildAnnotations(input: {
  readonly snapshot: CheckAnnotationSnapshot;
  readonly selectedRuns: readonly FrontendBuildRunSelection[];
  readonly changedFiles: readonly ChangedFile[];
  readonly coverage: 'complete' | 'missing' | 'incomplete';
}): FrontendBuildAnnotationProjection {
  if (
    !input ||
    !Array.isArray(input.selectedRuns) ||
    input.selectedRuns.length > 100 ||
    !Array.isArray(input.changedFiles) ||
    !['complete', 'missing', 'incomplete'].includes(input.coverage)
  )
    throw new NormalizationError('invalid_input');
  const selected = new Set<string>();
  for (const run of input.selectedRuns) {
    if (
      !run ||
      !Number.isSafeInteger(run.appId) ||
      run.appId < 1 ||
      !Number.isSafeInteger(run.checkRunId) ||
      run.checkRunId < 1
    )
      throw new NormalizationError('invalid_provenance');
    const key = `${run.appId}:${run.checkRunId}`;
    if (selected.has(key)) throw new NormalizationError('invalid_input');
    selected.add(key);
  }
  if (input.coverage === 'complete' && selected.size === 0)
    throw new NormalizationError('invalid_input');
  if (input.coverage === 'missing' && selected.size > 0)
    throw new NormalizationError('invalid_input');

  const reconciled = reconcileCheckAnnotations(input.snapshot);
  const byRun = new Map(
    reconciled.map((entry) => [`${entry.checkRun.appId}:${entry.checkRun.checkRunId}`, entry]),
  );
  for (const key of selected) {
    if (!byRun.has(key)) throw new NormalizationError('invalid_provenance');
  }
  const changedLines = indexChangedLines(input.changedFiles);
  const diagnostics: FrontendBuildDiagnostic[] = [];
  let unresolvedCount = 0;
  for (const key of selected) {
    const entry = byRun.get(key)!;
    unresolvedCount += entry.unresolved.length;
    for (const index of entry.countable) {
      const result = entry.evidence.results[index]!;
      diagnostics.push({
        ...entry.checkRun,
        ruleId: result.ruleId,
        message: result.message,
        severity: result.severity,
        path: result.path,
        startLine: result.startLine,
        endLine: result.endLine,
        change: (changedLines.get(result.path) ?? []).some(
          (range) => range.start <= result.endLine && range.end >= result.startLine,
        )
          ? 'changed_line'
          : matchChange(changedLines, result.path, null),
        evidenceLevel: 'static_tool',
      });
    }
  }
  const card =
    input.coverage === 'missing'
      ? 'No frontend build checks selected.'
      : input.coverage === 'incomplete'
        ? 'Frontend build coverage is incomplete.'
        : diagnostics.length > 0
          ? `${diagnostics.length} frontend build diagnostic${diagnostics.length === 1 ? '' : 's'} observed.`
          : unresolvedCount > 0
            ? `Frontend build coverage has ${unresolvedCount} unresolved annotation${unresolvedCount === 1 ? '' : 's'}.`
            : 'Frontend build checks ran; no diagnostics were observed.';
  return Object.freeze({
    diagnostics: Object.freeze(diagnostics.map((diagnostic) => Object.freeze(diagnostic))),
    unresolvedCount,
    card,
    summary: card,
  });
}
