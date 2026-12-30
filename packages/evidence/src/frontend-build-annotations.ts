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

export interface FrontendBuildFinding {
  readonly id: string;
  readonly headSha: string;
}

/** A caller-verified link to the original normalized result in one selected check run. */
export interface FrontendBuildFindingAssociation extends FrontendBuildRunSelection {
  readonly resultIndex: number;
  readonly findingId: string;
}

export interface FrontendBuildFindingLink extends FrontendBuildRunSelection {
  readonly resultIndex: number;
  readonly findingId: string;
  readonly evidenceLevel: 'static_tool';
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

/**
 * Projects independently verified finding links from selected, countable annotations.
 * Findings must belong to the exact head captured by the annotation snapshot.
 */
export function projectFrontendBuildFindingLinks(input: {
  readonly snapshot: CheckAnnotationSnapshot;
  readonly selectedRuns: readonly FrontendBuildRunSelection[];
  readonly findings: readonly FrontendBuildFinding[];
  readonly associations: readonly FrontendBuildFindingAssociation[];
  readonly coverage: 'complete' | 'missing' | 'incomplete';
}): readonly FrontendBuildFindingLink[] {
  if (
    !input ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000 ||
    !Array.isArray(input.associations) ||
    input.associations.length > 2000
  )
    throw new NormalizationError('invalid_input');

  // Reuse the annotation projection's selection and coverage validation. Its emitted
  // diagnostics retain their source identity below via the reconciled result indexes.
  projectFrontendBuildAnnotations({
    snapshot: input.snapshot,
    selectedRuns: input.selectedRuns,
    changedFiles: [],
    coverage: input.coverage,
  });
  const findings = new Map<string, FrontendBuildFinding>();
  for (const finding of input.findings) {
    if (
      !finding ||
      typeof finding.id !== 'string' ||
      !finding.id.trim() ||
      findings.has(finding.id) ||
      typeof finding.headSha !== 'string' ||
      finding.headSha !== input.snapshot.scope.headSha
    )
      throw new NormalizationError('invalid_provenance');
    findings.set(finding.id, finding);
  }

  const selected = new Set(input.selectedRuns.map((run) => `${run.appId}:${run.checkRunId}`));
  const reconciled = reconcileCheckAnnotations(input.snapshot);
  const byRun = new Map(
    reconciled.map((entry) => [`${entry.checkRun.appId}:${entry.checkRun.checkRunId}`, entry]),
  );
  const seenResults = new Set<string>();
  const seenFindings = new Set<string>();
  const links: FrontendBuildFindingLink[] = [];
  for (const association of input.associations) {
    if (
      !association ||
      !Number.isSafeInteger(association.appId) ||
      association.appId < 1 ||
      !Number.isSafeInteger(association.checkRunId) ||
      association.checkRunId < 1 ||
      !Number.isSafeInteger(association.resultIndex) ||
      association.resultIndex < 0 ||
      typeof association.findingId !== 'string' ||
      !association.findingId.trim()
    )
      throw new NormalizationError('invalid_input');
    const runKey = `${association.appId}:${association.checkRunId}`;
    const resultKey = `${runKey}:${association.resultIndex}`;
    if (
      !selected.has(runKey) ||
      !findings.has(association.findingId) ||
      seenResults.has(resultKey) ||
      seenFindings.has(association.findingId)
    )
      throw new NormalizationError('invalid_provenance');
    const entry = byRun.get(runKey);
    if (!entry || !entry.countable.includes(association.resultIndex))
      throw new NormalizationError('invalid_provenance');
    seenResults.add(resultKey);
    seenFindings.add(association.findingId);
    links.push({
      appId: association.appId,
      checkRunId: association.checkRunId,
      resultIndex: association.resultIndex,
      findingId: association.findingId,
      evidenceLevel: 'static_tool',
    });
  }
  return Object.freeze(links.map((link) => Object.freeze(link)));
}
