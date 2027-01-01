import { z } from 'zod';
import { compareCodepoints } from './ordering.js';
import { sanitizePublishedText } from './sanitize.js';

const NonNegativeMicros = z.number().int().min(0);
const Count = z.number().int().min(0);
const AverageMicros = z.number().min(0);

export const CostPerPullRequestEntrySchema = z
  .object({
    reviewRunId: z.string().trim().min(1).optional(),
    repository: z.string().trim().min(1),
    pullRequestNumber: z.number().int().positive(),
    preset: z.string().trim().min(1),
    completedAt: z.string().datetime({ offset: true }),
    committedMicros: NonNegativeMicros.default(0),
    reservedMicros: NonNegativeMicros.default(0),
    actualMicros: NonNegativeMicros,
  })
  .strict();
export type CostPerPullRequestEntryInput = z.input<typeof CostPerPullRequestEntrySchema>;
export type CostPerPullRequestEntry = z.infer<typeof CostPerPullRequestEntrySchema>;

export const CostPerPullRequestPresetSummarySchema = z
  .object({
    preset: z.string().min(1),
    pullRequests: Count,
    runs: Count,
    totalCommittedMicros: NonNegativeMicros,
    totalReservedMicros: NonNegativeMicros,
    totalActualMicros: NonNegativeMicros,
    averageActualMicros: AverageMicros,
    medianActualMicros: AverageMicros,
    p95ActualMicros: AverageMicros,
  })
  .strict();
export type CostPerPullRequestPresetSummary = z.infer<typeof CostPerPullRequestPresetSummarySchema>;

export const CostPerPullRequestWeekSchema = z
  .object({
    week: z.string().regex(/^\d{4}-W\d{2}$/),
    preset: z.string().min(1),
    pullRequests: Count,
    runs: Count,
    totalCommittedMicros: NonNegativeMicros,
    totalReservedMicros: NonNegativeMicros,
    totalActualMicros: NonNegativeMicros,
    averageActualMicros: AverageMicros,
  })
  .strict();
export type CostPerPullRequestWeek = z.infer<typeof CostPerPullRequestWeekSchema>;

export const CostPerPullRequestReportSchema = z
  .object({
    byPreset: z.array(CostPerPullRequestPresetSummarySchema),
    weekly: z.array(CostPerPullRequestWeekSchema),
  })
  .strict();
export type CostPerPullRequestReport = z.infer<typeof CostPerPullRequestReportSchema>;

/**
 * ISO-8601 week label (`YYYY-Www`) in UTC. A timestamp with an offset is converted
 * to its UTC instant before the week is calculated, so reporting is timezone-stable.
 */
export function isoWeekOf(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : new Date(value.getTime());
  if (Number.isNaN(date.getTime())) {
    throw new Error('invalid timestamp for ISO week');
  }

  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

interface CostBucket {
  readonly preset: string;
  runs: number;
  totalCommittedMicros: number;
  totalReservedMicros: number;
  totalActualMicros: number;
  readonly pullRequestCosts: Map<string, number>;
}

interface WeeklyBucket extends CostBucket {
  readonly week: string;
}

function addToBucket(
  bucket: CostBucket,
  pullRequestKey: string,
  entry: CostPerPullRequestEntry,
): void {
  bucket.runs += 1;
  bucket.totalCommittedMicros += entry.committedMicros;
  bucket.totalReservedMicros += entry.reservedMicros;
  bucket.totalActualMicros += entry.actualMicros;
  bucket.pullRequestCosts.set(
    pullRequestKey,
    (bucket.pullRequestCosts.get(pullRequestKey) ?? 0) + entry.actualMicros,
  );
}

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

/** Nearest-rank p95 over unique pull-request costs. */
function p95(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}

function average(total: number, count: number): number {
  return count === 0 ? 0 : total / count;
}

function summarizePreset(bucket: CostBucket): CostPerPullRequestPresetSummary {
  const costs = [...bucket.pullRequestCosts.values()];
  return CostPerPullRequestPresetSummarySchema.parse({
    preset: bucket.preset,
    pullRequests: costs.length,
    runs: bucket.runs,
    totalCommittedMicros: bucket.totalCommittedMicros,
    totalReservedMicros: bucket.totalReservedMicros,
    totalActualMicros: bucket.totalActualMicros,
    averageActualMicros: average(bucket.totalActualMicros, costs.length),
    medianActualMicros: median(costs),
    p95ActualMicros: p95(costs),
  });
}

function summarizeWeek(bucket: WeeklyBucket): CostPerPullRequestWeek {
  return CostPerPullRequestWeekSchema.parse({
    week: bucket.week,
    preset: bucket.preset,
    pullRequests: bucket.pullRequestCosts.size,
    runs: bucket.runs,
    totalCommittedMicros: bucket.totalCommittedMicros,
    totalReservedMicros: bucket.totalReservedMicros,
    totalActualMicros: bucket.totalActualMicros,
    averageActualMicros: average(bucket.totalActualMicros, bucket.pullRequestCosts.size),
  });
}

/**
 * Build weekly and per-preset cost-per-PR statistics from review cost rows. Costs are
 * grouped by a case-insensitive repository + PR number identity, so multiple runs of
 * one PR count as one pull request for averages while still contributing all runs to
 * totals. Duplicate reviewRunId values are rejected to prevent double-counting a retry.
 */
export function buildCostPerPullRequestReport(
  entries: readonly CostPerPullRequestEntryInput[],
): CostPerPullRequestReport {
  const parsed = entries.map((entry) => CostPerPullRequestEntrySchema.parse(entry));
  const seenRuns = new Set<string>();
  const byPreset = new Map<string, CostBucket>();
  const weekly = new Map<string, WeeklyBucket>();

  for (const entry of parsed) {
    if (entry.reviewRunId !== undefined) {
      if (seenRuns.has(entry.reviewRunId)) {
        throw new Error(`duplicate reviewRunId ${entry.reviewRunId} in cost report`);
      }
      seenRuns.add(entry.reviewRunId);
    }

    const pullRequestKey = `${entry.repository.toLowerCase()}#${entry.pullRequestNumber}`;
    let presetBucket = byPreset.get(entry.preset);
    if (presetBucket === undefined) {
      presetBucket = {
        preset: entry.preset,
        runs: 0,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 0,
        pullRequestCosts: new Map(),
      };
      byPreset.set(entry.preset, presetBucket);
    }
    addToBucket(presetBucket, pullRequestKey, entry);

    const week = isoWeekOf(entry.completedAt);
    const weeklyKey = `${week}\u0000${entry.preset}`;
    let weeklyBucket = weekly.get(weeklyKey);
    if (weeklyBucket === undefined) {
      weeklyBucket = {
        week,
        preset: entry.preset,
        runs: 0,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 0,
        pullRequestCosts: new Map(),
      };
      weekly.set(weeklyKey, weeklyBucket);
    }
    addToBucket(weeklyBucket, pullRequestKey, entry);
  }

  return CostPerPullRequestReportSchema.parse({
    byPreset: [...byPreset.values()]
      .sort((left, right) => compareCodepoints(left.preset, right.preset))
      .map(summarizePreset),
    weekly: [...weekly.values()]
      .sort(
        (left, right) =>
          compareCodepoints(left.week, right.week) || compareCodepoints(left.preset, right.preset),
      )
      .map(summarizeWeek),
  });
}

function formatMicros(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatTableCell(value: string): string {
  return sanitizePublishedText(value, { singleLine: true })
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim();
}

/**
 * Render a report for a weekly digest or an evaluation report. Amounts stay in ledger
 * micros so the caller can apply the account currency rather than assuming USD.
 */
export function renderCostPerPullRequestReport(report: CostPerPullRequestReport): string {
  const parsed = CostPerPullRequestReportSchema.parse(report);
  const byPreset = [...parsed.byPreset].sort((left, right) =>
    compareCodepoints(left.preset, right.preset),
  );
  const weekly = [...parsed.weekly].sort(
    (left, right) =>
      compareCodepoints(left.week, right.week) || compareCodepoints(left.preset, right.preset),
  );
  const lines: string[] = [
    '# Cost per pull request by preset',
    '',
    'Amounts are in ledger micros (1,000,000 micros = 1 unit of the ledger currency).',
    '',
    '## By preset',
    '',
    '| Preset | PRs | Runs | Total committed | Total reserved | Total actual | Avg actual/PR | Median actual/PR | p95 actual/PR |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  if (byPreset.length === 0) {
    lines.push('| _none_ | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |');
  } else {
    for (const summary of byPreset) {
      lines.push(
        `| ${formatTableCell(summary.preset)} | ${summary.pullRequests} | ${summary.runs} | ${formatMicros(summary.totalCommittedMicros)} | ${formatMicros(summary.totalReservedMicros)} | ${formatMicros(summary.totalActualMicros)} | ${formatMicros(summary.averageActualMicros)} | ${formatMicros(summary.medianActualMicros)} | ${formatMicros(summary.p95ActualMicros)} |`,
      );
    }
  }

  lines.push(
    '',
    '## Weekly',
    '',
    '| Week | Preset | PRs | Runs | Total committed | Total reserved | Total actual | Avg actual/PR |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  );

  if (weekly.length === 0) {
    lines.push('| _none_ | _none_ | 0 | 0 | 0 | 0 | 0 | 0 |');
  } else {
    for (const week of weekly) {
      lines.push(
        `| ${week.week} | ${formatTableCell(week.preset)} | ${week.pullRequests} | ${week.runs} | ${formatMicros(week.totalCommittedMicros)} | ${formatMicros(week.totalReservedMicros)} | ${formatMicros(week.totalActualMicros)} | ${formatMicros(week.averageActualMicros)} |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}
