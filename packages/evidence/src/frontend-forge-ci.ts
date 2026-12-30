import type { NormalizedJunit } from './junit.js';
import type { NormalizedToolJson } from './json-normalizer.js';
import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
interface Finding {
  readonly id: string;
  readonly evidenceLevel: Level;
}
interface ReportScope extends AnnotationScope {
  readonly id: string;
}
type Report =
  | (ReportScope & { readonly evidence: NormalizedJunit })
  | (ReportScope & { readonly evidence: NormalizedToolJson });
interface Match {
  readonly findingId: string;
  readonly reportId: string;
  readonly testCaseIndex: number;
}

const nonblankId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/**
 * Pure projection of an authoritative, complete snapshot. The caller must authorize
 * and verify the scope and execution, and independently attest each finding/test
 * relationship. This is not an upload endpoint, a provenance authority, or a dashboard view.
 */
export function evaluateFrontendCi(input: {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly otherCiEvidencePresent: boolean;
  readonly reports: readonly Report[];
  readonly findings: readonly Finding[];
  readonly matches: readonly Match[];
}): { readonly findings: readonly Finding[]; readonly card: string; readonly summary: string } {
  const scope = input.scope;
  if (
    !scope ||
    !Number.isSafeInteger(scope.installationId) ||
    scope.installationId < 1 ||
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId < 1 ||
    !/^[a-f0-9]{40}$/u.test(scope.headSha) ||
    input.complete !== true ||
    typeof input.otherCiEvidencePresent !== 'boolean' ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.matches) ||
    input.reports.length > 100 ||
    input.findings.length > 1000 ||
    input.matches.length > 20000
  )
    throw new NormalizationError('invalid_input');
  const reports = new Map<string, Report>();
  for (const report of input.reports) {
    const evidence = report?.evidence;
    const isJunit = evidence?.format === 'junit-xml';
    const isVitest = evidence?.format === 'vitest-json';
    if (
      !report ||
      !nonblankId(report.id) ||
      reports.has(report.id) ||
      report.installationId !== scope.installationId ||
      report.repositoryId !== scope.repositoryId ||
      report.headSha !== scope.headSha ||
      (!isJunit && !isVitest) ||
      evidence.source !== 'test' ||
      evidence.evidenceLevel !== 'test_reproduced' ||
      (evidence.tier !== 1 && evidence.tier !== 2) ||
      (isJunit && !Array.isArray(evidence.testCases)) ||
      (isVitest &&
        (evidence.origin !== 'executed' ||
          evidence.tool?.name !== 'vitest' ||
          !Array.isArray(evidence.results)))
    )
      throw new NormalizationError('invalid_provenance');
    reports.set(report.id, report);
  }
  const findings = new Map<string, Finding>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !nonblankId(finding.id) ||
      findings.has(finding.id) ||
      !['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'].includes(
        finding.evidenceLevel,
      )
    )
      throw new NormalizationError('invalid_input');
    findings.set(finding.id, { ...finding });
  }
  for (const match of input.matches) {
    if (
      !match ||
      !nonblankId(match.findingId) ||
      !nonblankId(match.reportId) ||
      !Number.isSafeInteger(match.testCaseIndex) ||
      match.testCaseIndex < 0
    )
      throw new NormalizationError('invalid_input');
    const finding = findings.get(match.findingId);
    const report = reports.get(match.reportId);
    if (!finding || !report) throw new NormalizationError('invalid_input');
    const evidence = report.evidence;
    const failed =
      evidence.format === 'junit-xml'
        ? match.testCaseIndex < evidence.testCases.length &&
          ['failed', 'error'].includes(evidence.testCases[match.testCaseIndex]!.status)
        : match.testCaseIndex < evidence.results.length &&
          evidence.results[match.testCaseIndex]!.status === 'failed';
    if (
      match.testCaseIndex >=
      (evidence.format === 'junit-xml' ? evidence.testCases.length : evidence.results.length)
    )
      throw new NormalizationError('invalid_input');
    if (
      failed &&
      (finding.evidenceLevel === 'model_inferred' || finding.evidenceLevel === 'static_tool')
    )
      findings.set(finding.id, { ...finding, evidenceLevel: 'test_reproduced' });
  }
  const text =
    reports.size === 0 && !input.otherCiEvidencePresent
      ? 'No CI evidence available.'
      : 'CI evidence available.';
  return { findings: [...findings.values()], card: text, summary: text };
}
