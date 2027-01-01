import type { AnnotationScope } from './check-annotation-ingestion.js';
import {
  projectCleanCodeResultLinks,
  type CleanCodeResultAssociation,
  type CleanCodeResultFinding,
  type CleanCodeResultLinksProjection,
  type CleanCodeResultReport,
} from './clean-code-result-links.js';
import { NormalizationError, unsafeCharacters } from './sarif.js';

export interface CleanCodeResultDriverPin {
  readonly name: string;
  readonly version?: string;
}

export interface CleanCodeResultLocationAssociation extends CleanCodeResultAssociation {
  /** Expected normalized SARIF rule identifier at resultIndex. */
  readonly ruleId: string;
  /** Expected normalized repository-relative path at resultIndex. */
  readonly path: string;
  /** Expected inclusive one-based start line at resultIndex. */
  readonly startLine: number;
  /** Expected inclusive one-based end line at resultIndex. */
  readonly endLine: number;
  /**
   * Optional pinned SARIF driver identity. When provided, name and any supplied
   * version must match the report's normalized tool driver exactly.
   */
  readonly tool?: CleanCodeResultDriverPin;
}

const MAX_REPORTS = 100;
const MAX_ASSOCIATIONS = 4000;

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
}

function validText(value: unknown, maximum: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximum &&
    !unsafeCharacters(value)
  );
}

function validLine(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function validDriverPin(tool: unknown): tool is CleanCodeResultDriverPin {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return false;
  const candidate = tool as Record<string, unknown>;
  if (!validText(candidate.name, 128)) return false;
  if (candidate.version !== undefined && !validText(candidate.version, 128)) return false;
  return true;
}

/**
 * Validates independently authorized CleanCode associations against the exact
 * normalized SARIF result at `(reportId, resultIndex)` before delegating to
 * `projectCleanCodeResultLinks`.
 *
 * An in-range index can refer to a different result after report reordering.
 * Any mismatch in rule ID, repository path, line range, or pinned driver is
 * rejected with `NormalizationError('invalid_input')`; this adapter never
 * searches for a similar result as a substitute.
 */
export function projectCleanCodeResultLocationBindings<T extends CleanCodeResultFinding>(input: {
  readonly scope: AnnotationScope;
  /** False unless all relevant CleanCode CI sources were collected consistently. */
  readonly complete: boolean;
  readonly reports: readonly CleanCodeResultReport[];
  readonly findings: readonly T[];
  /** Independently verified associations carrying expected rule, location, and optional driver pin. */
  readonly associations: readonly CleanCodeResultLocationAssociation[];
}): CleanCodeResultLinksProjection<T> {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.associations)
  )
    throw new NormalizationError('invalid_input');
  if (input.reports.length > MAX_REPORTS || input.associations.length > MAX_ASSOCIATIONS)
    throw new NormalizationError('size_limit');

  const reports = new Map<string, CleanCodeResultReport>();
  for (const report of input.reports) {
    if (
      !report ||
      !validId(report.reportId) ||
      reports.has(report.reportId) ||
      !report.evidence?.tool ||
      !Array.isArray(report.evidence.results)
    )
      throw new NormalizationError('invalid_provenance');
    reports.set(report.reportId, report);
  }

  const delegated: CleanCodeResultAssociation[] = [];
  for (const association of input.associations) {
    if (
      !association ||
      !validId(association.findingId) ||
      !validId(association.reportId) ||
      !Number.isSafeInteger(association.resultIndex) ||
      association.resultIndex < 0 ||
      !validText(association.ruleId, 512) ||
      !validText(association.path, 4096) ||
      !validLine(association.startLine) ||
      !validLine(association.endLine) ||
      association.endLine < association.startLine ||
      (association.tool !== undefined && !validDriverPin(association.tool))
    )
      throw new NormalizationError('invalid_input');

    const report = reports.get(association.reportId);
    if (!report || association.resultIndex >= report.evidence.results.length)
      throw new NormalizationError('invalid_input');

    const result = report.evidence.results[association.resultIndex];
    if (
      !result ||
      result.ruleId !== association.ruleId ||
      result.path !== association.path ||
      result.startLine !== association.startLine ||
      result.endLine !== association.endLine
    )
      throw new NormalizationError('invalid_input');

    if (association.tool !== undefined) {
      if (
        report.evidence.tool.name !== association.tool.name ||
        (association.tool.version !== undefined &&
          report.evidence.tool.version !== association.tool.version)
      )
        throw new NormalizationError('invalid_input');
    }

    delegated.push({
      findingId: association.findingId,
      reportId: association.reportId,
      resultIndex: association.resultIndex,
    });
  }

  return projectCleanCodeResultLinks({
    scope: input.scope,
    complete: input.complete,
    reports: input.reports,
    findings: input.findings,
    associations: delegated,
  });
}
