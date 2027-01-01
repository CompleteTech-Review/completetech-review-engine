import { sanitizePublishedText } from '@ctr/core';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
  type BaselineCostEvidenceReport,
} from './baseline-cost-evidence.js';

type BaselineGroup = BaselineCostEvidenceReport['groups'][number];

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function escapeCell(value: string, fallback = 'Unavailable'): string {
  const sanitized = sanitizePublishedText(value, { singleLine: true })
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim();
  return sanitized === '' ? fallback : sanitized;
}

function formatMicros(value: number): string {
  if (!Number.isFinite(value) || value < 0) return 'Not measured';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function groupSortKey(group: BaselineGroup): string {
  return JSON.stringify([
    group.corpusDigest,
    group.configuration.agent,
    group.configuration.agentVersion,
    group.configuration.preset,
    group.configuration.presetVersion,
    group.configuration.model,
    group.configuration.modelVersion,
  ]);
}

function formatIncompleteRuns(incompleteRuns: BaselineGroup['incompleteRuns']): string {
  if (incompleteRuns.length === 0) return '0';
  const counts = new Map<string, number>();
  for (const run of incompleteRuns) {
    const status = escapeCell(run.status, 'unknown');
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const breakdown = [...counts.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([status, count]) => `${status}: ${count}`)
    .join(', ');
  return `${incompleteRuns.length} (${breakdown})`;
}

function formatPrecision(metrics: BaselineGroup['metrics']): string {
  if (metrics === null) return 'Not available (no completed cases)';
  const numerator = metrics.truePositives;
  const denominator = metrics.truePositives + metrics.falsePositives;
  if (denominator === 0 || metrics.precision === null) {
    return `Undefined (${numerator}/${denominator})`;
  }
  return `${metrics.precision.toFixed(4)} (${numerator}/${denominator})`;
}

function formatRow(group: BaselineGroup): string {
  const corpusDigest = escapeCell(group.corpusDigest);
  const agent = `${escapeCell(group.configuration.agent)} (${escapeCell(group.configuration.agentVersion)})`;
  const preset = `${escapeCell(group.configuration.preset)} (${escapeCell(group.configuration.presetVersion)})`;
  const model = `${escapeCell(group.configuration.model)} (${escapeCell(group.configuration.modelVersion)})`;
  const configDigests = [...group.configurationDigests]
    .sort(compareCodeUnits)
    .map((digest) => escapeCell(digest))
    .join(', ');
  const completedRuns = String(group.completedRuns);
  const incompleteRuns = formatIncompleteRuns(group.incompleteRuns);
  const completedCases = String(group.completedCases);
  const precision = formatPrecision(group.metrics);
  const mappingCoverage = `${group.costCoverage.mappedCases}/${group.costCoverage.completedCases}`;
  const spendCoverage = `${group.costCoverage.observedCases}/${group.costCoverage.completedCases}`;

  const measured =
    group.costPerPrStatus === 'measured' && group.costCoverage.complete && group.costPerPr !== null;
  const costPerPr = measured
    ? `${formatMicros(group.costPerPr!.averageActualMicros)} (median ${formatMicros(group.costPerPr!.medianActualMicros)}, p95 ${formatMicros(group.costPerPr!.p95ActualMicros)}, ${group.costPerPr!.pullRequests} PRs, ${group.costPerPr!.runs} runs)`
    : 'Not measured';
  const totalActual = measured ? formatMicros(group.costPerPr!.totalActualMicros) : 'Not measured';
  const costStatus = measured ? 'measured' : 'not_measured';

  return `| ${corpusDigest} | ${agent} | ${preset} | ${model} | ${configDigests} | ${completedRuns} | ${incompleteRuns} | ${completedCases} | ${precision} | ${mappingCoverage} | ${spendCoverage} | ${costPerPr} | ${totalActual} | ${costStatus} |`;
}

/**
 * Format an already-computed {@link BaselineCostEvidenceReport} as a
 * reproducible local Markdown table using only allowlisted aggregate fields.
 *
 * Every displayed text field is sanitized and escaped for Markdown table cells.
 * Raw findings, repository names, and observation payloads are never emitted.
 */
export function formatM1BaselineMarkdown(report: BaselineCostEvidenceReport): string {
  if (!report || report.version !== 1 || !Array.isArray(report.groups)) {
    throw new Error('Invalid baseline cost evidence report');
  }

  const lines: string[] = [
    '# M1 baseline evaluation summary (offline)',
    '',
    'Local offline Markdown report generated from trusted, single-tenant recorded evaluations using `baselineCostEvidenceReport`. It includes only allowlisted aggregate fields and excludes raw findings, repository names, and observation payloads.',
    '',
    'Cost amounts are in ledger micros (1,000,000 micros = 1 unit of the ledger currency). Zero observed spend is preserved as `0`; missing mapping or observation coverage is reported as `Not measured`. Time to first review is `not_measured` in offline recorded evaluations.',
    '',
    'Publishing to the evals repository, selecting quality or cost thresholds, and certifying M1 are outside the scope of this report.',
    '',
  ];

  if (report.groups.length === 0) {
    lines.push('No evaluation groups recorded.');
    return `${lines.join('\n')}\n`;
  }

  const sortedGroups = [...report.groups].sort((left, right) =>
    compareCodeUnits(groupSortKey(left), groupSortKey(right)),
  );

  lines.push(
    '| Corpus digest | Agent (version) | Preset (version) | Model (version) | Configuration digests | Completed runs | Incomplete runs | Completed cases | Precision (TP / (TP + FP)) | Mapping coverage | Spend coverage | Actual cost / PR (micros) | Total actual (micros) | Cost status |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |',
  );

  for (const group of sortedGroups) {
    lines.push(formatRow(group));
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Validate trusted, single-tenant recorded evaluations with
 * {@link baselineCostEvidenceReport} and render a reproducible local Markdown
 * baseline report. No storage, provider, or network access is performed.
 */
export function renderM1BaselineMarkdown(input: BaselineCostEvidenceInput): string {
  return formatM1BaselineMarkdown(baselineCostEvidenceReport(input));
}
