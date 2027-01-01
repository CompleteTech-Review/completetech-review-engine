import type { AnnotationScope } from './check-annotation-ingestion.js';
import { evaluateFrontendTscDiagnostics } from './frontend-tsc-diagnostics.js';
import { NormalizationError, unsafeCharacters } from './sarif.js';

type EvaluationInput = Parameters<typeof evaluateFrontendTscDiagnostics>[0];
type EvaluationResult = ReturnType<typeof evaluateFrontendTscDiagnostics>;
type Project = EvaluationInput['projects'][number];
type Finding = EvaluationInput['findings'][number];
type Diagnostic = Project['diagnostics'][number];
type ProjectStatus = Project['status'];

export interface ExpectedCompilerProject {
  readonly projectId: string;
  readonly attemptId: string;
  readonly configPath: string;
  readonly pinnedVersion: string;
}

export interface CompilerProjectAttemptReport extends AnnotationScope {
  readonly projectId: string;
  readonly attemptId: string;
  readonly configPath: string;
  readonly status: ProjectStatus;
  readonly pinnedVersion: string;
  readonly executedVersion: string;
  readonly diagnostics: readonly Diagnostic[];
}

export interface AttemptDiagnosticLink extends AnnotationScope {
  readonly findingId: string;
  readonly projectId: string;
  readonly attemptId: string;
  readonly diagnosticIndex: number;
  readonly verified: true;
}

export interface SelectedCompilerProject {
  readonly projectId: string;
  readonly attemptId: string;
  readonly configPath: string;
  readonly status: ProjectStatus;
  readonly missingReport: boolean;
}

const MAX_EXPECTED_PROJECTS = 100;
const MAX_REPORTS = 2000;
const MAX_FINDINGS = 1000;
const MAX_LINKS = 20000;
const VALID_STATUSES: readonly ProjectStatus[] = ['succeeded', 'partial', 'missing', 'failed'];

const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

const validText = (value: unknown): value is string => nonblank(value) && !unsafeCharacters(value);

const validScope = (scope: AnnotationScope): boolean =>
  !!scope &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/u.test(scope.headSha);

const sameScope = (left: AnnotationScope, right: AnnotationScope): boolean =>
  left.installationId === right.installationId &&
  left.repositoryId === right.repositoryId &&
  left.headSha === right.headSha;

/**
 * Offline selection step before `evaluateFrontendTscDiagnostics` for CI matrices that
 * rerun only a subset of TypeScript projects. Selects reports and verified links tied
 * to the caller's explicit trusted current attempt identities for the target scope.
 * Never launches `tsc`, authenticates CI execution, or infers links from messages.
 */
export function evaluateFrontendCompilerProjectRetries(input: {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly otherCiEvidencePresent: boolean;
  readonly expectedProjects: readonly ExpectedCompilerProject[];
  readonly reports: readonly CompilerProjectAttemptReport[];
  readonly findings: readonly Finding[];
  readonly links: readonly AttemptDiagnosticLink[];
}): {
  readonly findings: EvaluationResult['findings'];
  readonly card: string;
  readonly summary: string;
  readonly selectedProjects: readonly SelectedCompilerProject[];
} {
  if (
    !input ||
    !validScope(input.scope) ||
    input.complete !== true ||
    typeof input.otherCiEvidencePresent !== 'boolean' ||
    !Array.isArray(input.expectedProjects) ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.links) ||
    input.expectedProjects.length > MAX_EXPECTED_PROJECTS ||
    input.findings.length > MAX_FINDINGS ||
    input.links.length > MAX_LINKS
  )
    throw new NormalizationError('invalid_input');

  if (input.reports.length > MAX_REPORTS) throw new NormalizationError('size_limit');

  const expectedById = new Map<string, ExpectedCompilerProject>();
  for (const expected of input.expectedProjects) {
    if (
      !expected ||
      !validText(expected.projectId) ||
      expectedById.has(expected.projectId) ||
      !validText(expected.attemptId) ||
      !validText(expected.configPath) ||
      !validText(expected.pinnedVersion)
    )
      throw new NormalizationError('invalid_provenance');
    expectedById.set(expected.projectId, expected);
  }

  const selectedReports = new Map<string, CompilerProjectAttemptReport>();
  for (const report of input.reports) {
    if (
      !report ||
      !validScope(report) ||
      !validText(report.projectId) ||
      !validText(report.attemptId) ||
      !validText(report.configPath) ||
      !VALID_STATUSES.includes(report.status) ||
      !validText(report.pinnedVersion) ||
      !validText(report.executedVersion) ||
      !Array.isArray(report.diagnostics)
    )
      throw new NormalizationError('invalid_provenance');

    if (!sameScope(report, input.scope)) continue;
    const expected = expectedById.get(report.projectId);
    if (!expected || report.attemptId !== expected.attemptId) continue;

    if (selectedReports.has(report.projectId)) throw new NormalizationError('invalid_provenance');
    if (
      report.configPath !== expected.configPath ||
      report.pinnedVersion !== expected.pinnedVersion ||
      report.executedVersion !== expected.pinnedVersion
    )
      throw new NormalizationError('invalid_provenance');

    selectedReports.set(report.projectId, report);
  }

  const projects: Project[] = [];
  const selectedProjects: SelectedCompilerProject[] = [];
  for (const expected of input.expectedProjects) {
    const report = selectedReports.get(expected.projectId);
    if (report) {
      projects.push({
        installationId: report.installationId,
        repositoryId: report.repositoryId,
        headSha: report.headSha,
        id: report.projectId,
        status: report.status,
        pinnedVersion: report.pinnedVersion,
        executedVersion: report.executedVersion,
        configPath: report.configPath,
        diagnostics: report.diagnostics,
      });
      selectedProjects.push({
        projectId: expected.projectId,
        attemptId: expected.attemptId,
        configPath: expected.configPath,
        status: report.status,
        missingReport: false,
      });
    } else {
      projects.push({
        installationId: input.scope.installationId,
        repositoryId: input.scope.repositoryId,
        headSha: input.scope.headSha,
        id: expected.projectId,
        status: 'missing',
        pinnedVersion: expected.pinnedVersion,
        executedVersion: expected.pinnedVersion,
        configPath: expected.configPath,
        diagnostics: [],
      });
      selectedProjects.push({
        projectId: expected.projectId,
        attemptId: expected.attemptId,
        configPath: expected.configPath,
        status: 'missing',
        missingReport: true,
      });
    }
  }

  const links: EvaluationInput['links'][number][] = [];
  for (const link of input.links) {
    if (
      !link ||
      !validScope(link) ||
      !nonblank(link.findingId) ||
      !validText(link.projectId) ||
      !validText(link.attemptId) ||
      !Number.isSafeInteger(link.diagnosticIndex) ||
      link.diagnosticIndex < 0 ||
      link.verified !== true
    )
      throw new NormalizationError('invalid_input');

    if (!sameScope(link, input.scope)) continue;
    const expected = expectedById.get(link.projectId);
    if (!expected) throw new NormalizationError('invalid_input');
    if (link.attemptId !== expected.attemptId) continue;

    links.push({
      findingId: link.findingId,
      projectId: link.projectId,
      diagnosticIndex: link.diagnosticIndex,
      verified: link.verified,
    });
  }

  const evaluation = evaluateFrontendTscDiagnostics({
    scope: input.scope,
    complete: input.complete,
    otherCiEvidencePresent: input.otherCiEvidencePresent,
    projects,
    findings: input.findings,
    links,
  });

  return {
    findings: evaluation.findings,
    card: evaluation.card,
    summary: evaluation.summary,
    selectedProjects,
  };
}
