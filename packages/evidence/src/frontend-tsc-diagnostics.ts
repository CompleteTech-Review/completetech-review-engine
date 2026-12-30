import { NormalizationError, unsafeCharacters } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
type ProjectStatus = 'succeeded' | 'partial' | 'missing' | 'failed';
interface Diagnostic {
  readonly code: number;
  readonly category: 'error' | 'warning' | 'suggestion' | 'message';
  readonly path?: string;
  readonly span?: {
    readonly startLine: number;
    readonly startColumn: number;
    readonly endLine: number;
    readonly endColumn: number;
  };
}
interface Project extends AnnotationScope {
  readonly id: string;
  readonly status: ProjectStatus;
  readonly pinnedVersion: string;
  readonly executedVersion: string;
  readonly configPath: string;
  readonly diagnostics: readonly Diagnostic[];
}
interface Finding {
  readonly id: string;
  readonly evidenceLevel: Level;
}
interface Link {
  readonly findingId: string;
  readonly projectId: string;
  readonly diagnosticIndex: number;
  readonly verified: true;
}

const levels: readonly Level[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const validScope = (scope: AnnotationScope): boolean =>
  !!scope &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/u.test(scope.headSha);

/** Project a complete, already authenticated tsc snapshot. This never launches tsc,
 * authenticates setup, supplies source excerpts, or independently proves finding links. */
export function evaluateFrontendTscDiagnostics(input: {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly otherCiEvidencePresent: boolean;
  readonly projects: readonly Project[];
  readonly findings: readonly Finding[];
  readonly links: readonly Link[];
}): { readonly findings: readonly Finding[]; readonly card: string; readonly summary: string } {
  if (
    !input ||
    !validScope(input.scope) ||
    input.complete !== true ||
    typeof input.otherCiEvidencePresent !== 'boolean' ||
    !Array.isArray(input.projects) ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.links) ||
    input.projects.length > 100 ||
    input.findings.length > 1000 ||
    input.links.length > 20000
  )
    throw new NormalizationError('invalid_input');

  const projects = new Map<string, Project>();
  let diagnosticCount = 0;
  for (const project of input.projects) {
    if (
      !project ||
      !nonblank(project.id) ||
      projects.has(project.id) ||
      !validScope(project) ||
      project.installationId !== input.scope.installationId ||
      project.repositoryId !== input.scope.repositoryId ||
      project.headSha !== input.scope.headSha ||
      !['succeeded', 'partial', 'missing', 'failed'].includes(project.status) ||
      !nonblank(project.pinnedVersion) ||
      !nonblank(project.executedVersion) ||
      project.pinnedVersion !== project.executedVersion ||
      !nonblank(project.configPath) ||
      unsafeCharacters(project.configPath) ||
      !Array.isArray(project.diagnostics)
    )
      throw new NormalizationError('invalid_provenance');
    diagnosticCount += project.diagnostics.length;
    if (diagnosticCount > 2000) throw new NormalizationError('size_limit');
    for (const diagnostic of project.diagnostics) {
      if (
        !diagnostic ||
        !Number.isSafeInteger(diagnostic.code) ||
        diagnostic.code < 0 ||
        !['error', 'warning', 'suggestion', 'message'].includes(diagnostic.category) ||
        (diagnostic.path !== undefined &&
          (!nonblank(diagnostic.path) || unsafeCharacters(diagnostic.path)))
      )
        throw new NormalizationError('invalid_input');
      if (diagnostic.span !== undefined) {
        const span = diagnostic.span;
        if (
          !span ||
          ![span.startLine, span.startColumn, span.endLine, span.endColumn].every(
            Number.isSafeInteger,
          ) ||
          span.startLine < 1 ||
          span.startColumn < 1 ||
          span.endLine < span.startLine ||
          span.endColumn < 1 ||
          (span.endLine === span.startLine && span.endColumn < span.startColumn)
        )
          throw new NormalizationError('invalid_input');
      }
    }
    projects.set(project.id, project);
  }

  const findings = new Map<string, Finding>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !nonblank(finding.id) ||
      findings.has(finding.id) ||
      !levels.includes(finding.evidenceLevel)
    )
      throw new NormalizationError('invalid_input');
    findings.set(finding.id, { ...finding });
  }
  const uniqueLinks = new Set<string>();
  for (const link of input.links) {
    if (
      !link ||
      !nonblank(link.findingId) ||
      !nonblank(link.projectId) ||
      !Number.isSafeInteger(link.diagnosticIndex) ||
      link.diagnosticIndex < 0 ||
      link.verified !== true
    )
      throw new NormalizationError('invalid_input');
    const finding = findings.get(link.findingId);
    const project = projects.get(link.projectId);
    if (!finding || !project || link.diagnosticIndex >= project.diagnostics.length)
      throw new NormalizationError('invalid_input');
    const key = JSON.stringify([link.findingId, link.projectId, link.diagnosticIndex]);
    if (uniqueLinks.has(key)) throw new NormalizationError('invalid_input');
    uniqueLinks.add(key);
    if (
      project.status === 'succeeded' &&
      project.diagnostics[link.diagnosticIndex]?.category === 'error' &&
      finding.evidenceLevel === 'model_inferred'
    )
      findings.set(finding.id, { ...finding, evidenceLevel: 'static_tool' });
  }

  const projectsAvailable = input.projects.filter(
    (project) => project.status === 'succeeded' || project.status === 'partial',
  );
  const failedSetup = input.projects.some((project) => project.status === 'failed');
  const missing = input.projects.some((project) => project.status === 'missing');
  const partial =
    input.projects.some((project) => project.status === 'partial') ||
    (projectsAvailable.length > 0 && projectsAvailable.length !== input.projects.length);
  const message = partial
    ? 'TypeScript diagnostics availability is incomplete.'
    : failedSetup
      ? 'TypeScript diagnostics unavailable: compiler setup failed.'
      : missing
        ? 'TypeScript diagnostics unavailable: compiler output missing.'
        : projectsAvailable.length === 0
          ? input.otherCiEvidencePresent
            ? 'CI evidence available.'
            : 'No CI evidence available.'
          : projectsAvailable.every((project) => project.diagnostics.length === 0)
            ? 'TypeScript compilation succeeded with no diagnostics.'
            : 'TypeScript diagnostics available.';
  return { findings: [...findings.values()], card: message, summary: message };
}
