import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { NormalizedSarif, NormalizedSarifResult } from './sarif.js';
import { NormalizationError } from './sarif.js';

export type CleanCodeEvidenceLevel =
  'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';

export type CleanCodeResultCorrelation =
  | 'matched'
  | 'unrelated'
  | 'missing_association'
  | 'conflicting_association'
  | 'absent'
  | 'unknown';

export interface CleanCodeResultFinding {
  readonly id: string;
  readonly headSha: string;
  readonly evidenceLevel: CleanCodeEvidenceLevel;
}

export interface CleanCodeResultReport extends AnnotationScope {
  /** Stable identity assigned by the authenticated report source. */
  readonly reportId: string;
  readonly evidence: NormalizedSarif;
}

export interface CleanCodeResultAssociation {
  readonly findingId: string;
  readonly reportId: string;
  /** Exact zero-based index into the selected report's normalized results. */
  readonly resultIndex: number;
}

export interface CleanCodeResultEvidence {
  readonly reportId: string;
  readonly resultIndex: number;
  readonly tool: { readonly name: string; readonly version: string };
  readonly ruleId: string;
  readonly severity: NormalizedSarifResult['severity'];
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly evidenceLevel: 'static_tool';
}

export interface ProjectedCleanCodeFinding<T extends CleanCodeResultFinding> {
  readonly finding: T;
  readonly correlation: CleanCodeResultCorrelation;
  readonly evidence?: CleanCodeResultEvidence;
}

export interface CleanCodeResultLinksProjection<T extends CleanCodeResultFinding> {
  readonly availability: 'incomplete' | 'absent' | 'available';
  readonly findings: readonly ProjectedCleanCodeFinding<T>[];
  readonly card: string;
  readonly summary: string;
}

const MAX_FINDINGS = 2000;
const MAX_REPORTS = 100;
const MAX_ASSOCIATIONS = 4000;
const LEVELS: readonly CleanCodeEvidenceLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];

function validScope(scope: AnnotationScope): boolean {
  return Boolean(
    scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/u.test(scope.headSha),
  );
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
}

function sameScope(a: AnnotationScope, b: AnnotationScope): boolean {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

/**
 * Projects imported CleanCode SARIF into finding-level static evidence. The caller
 * must authenticate report scope and independently verify every association. This
 * pure internal adapter does not ingest uploads, expose report messages, or assert
 * test reproduction or runtime verification.
 */
export function projectCleanCodeResultLinks<T extends CleanCodeResultFinding>(input: {
  readonly scope: AnnotationScope;
  /** False unless all relevant CleanCode CI sources were collected consistently. */
  readonly complete: boolean;
  readonly reports: readonly CleanCodeResultReport[];
  readonly findings: readonly T[];
  /** Independently verified associations; report claims never establish a link. */
  readonly associations: readonly CleanCodeResultAssociation[];
}): CleanCodeResultLinksProjection<T> {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.associations)
  )
    throw new NormalizationError('invalid_input');
  if (
    input.reports.length > MAX_REPORTS ||
    input.findings.length > MAX_FINDINGS ||
    input.associations.length > MAX_ASSOCIATIONS
  )
    throw new NormalizationError('size_limit');

  const reports = new Map<string, CleanCodeResultReport>();
  let totalResults = 0;
  for (const report of input.reports) {
    if (
      !report ||
      !validId(report.reportId) ||
      reports.has(report.reportId) ||
      !validScope(report) ||
      !sameScope(input.scope, report) ||
      report.evidence?.format !== 'sarif-2.1.0' ||
      report.evidence.source !== 'static_tool' ||
      report.evidence.evidenceLevel !== 'static_tool' ||
      report.evidence.tier !== 1 ||
      !report.evidence.tool ||
      !['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'].includes(
        report.evidence.tool.name,
      ) ||
      !Array.isArray(report.evidence.results)
    )
      throw new NormalizationError('invalid_provenance');
    totalResults += report.evidence.results.length;
    if (totalResults > 2000) throw new NormalizationError('size_limit');
    reports.set(report.reportId, report);
  }

  const findings = new Map<string, T>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !validId(finding.id) ||
      findings.has(finding.id) ||
      !validScope({
        installationId: input.scope.installationId,
        repositoryId: input.scope.repositoryId,
        headSha: finding.headSha,
      }) ||
      !LEVELS.includes(finding.evidenceLevel)
    )
      throw new NormalizationError('invalid_input');
    if (finding.headSha !== input.scope.headSha) throw new NormalizationError('invalid_provenance');
    findings.set(finding.id, finding);
  }

  const links = new Map<string, CleanCodeResultAssociation[]>();
  for (const association of input.associations) {
    if (
      !association ||
      !validId(association.findingId) ||
      !findings.has(association.findingId) ||
      !validId(association.reportId) ||
      !Number.isSafeInteger(association.resultIndex) ||
      association.resultIndex < 0
    )
      throw new NormalizationError('invalid_input');
    const report = reports.get(association.reportId);
    if (!report || association.resultIndex >= report.evidence.results.length)
      throw new NormalizationError('invalid_input');
    const current = links.get(association.findingId) ?? [];
    current.push(association);
    links.set(association.findingId, current);
  }

  const projected = [...findings.values()].map((finding): ProjectedCleanCodeFinding<T> => {
    const associations = links.get(finding.id) ?? [];
    if (!input.complete) return { finding: { ...finding }, correlation: 'unknown' };
    if (input.reports.length === 0) return { finding: { ...finding }, correlation: 'absent' };
    if (associations.length === 0) return { finding: { ...finding }, correlation: 'unrelated' };
    if (associations.length > 1)
      return { finding: { ...finding }, correlation: 'conflicting_association' };
    const association = associations[0]!;
    const report = reports.get(association.reportId)!;
    const result = report.evidence.results[association.resultIndex]!;
    const evidence: CleanCodeResultEvidence = Object.freeze({
      reportId: association.reportId,
      resultIndex: association.resultIndex,
      tool: Object.freeze({ ...report.evidence.tool }),
      ruleId: result.ruleId,
      severity: result.severity,
      path: result.path,
      startLine: result.startLine,
      endLine: result.endLine,
      evidenceLevel: 'static_tool',
    });
    const projectedFinding =
      finding.evidenceLevel === 'model_inferred'
        ? ({ ...finding, evidenceLevel: 'static_tool' as const } as T)
        : { ...finding };
    return { finding: projectedFinding, correlation: 'matched', evidence };
  });

  const availability = !input.complete
    ? 'incomplete'
    : input.reports.length === 0
      ? 'absent'
      : 'available';
  const matched = projected.filter((item) => item.correlation === 'matched').length;
  const unrelated = projected.filter((item) => item.correlation === 'unrelated').length;
  const message =
    availability === 'incomplete'
      ? 'CleanCode CI evidence collection is incomplete.'
      : availability === 'absent'
        ? 'No CleanCode CI evidence is available.'
        : `CleanCode CI evidence is available: ${matched} matched and ${unrelated} unrelated finding(s).`;
  return { availability, findings: projected, card: message, summary: message };
}
