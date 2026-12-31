import { createHash } from 'node:crypto';
import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPerfLensComparison } from './perf-lens-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const forbiddenParamKeys = new Set(['__proto__', 'constructor', 'prototype']);
const metricKey = id.refine((value) => !forbiddenParamKeys.has(value));
const paramKey = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim() && !forbiddenParamKeys.has(value));
const paramsSchema = z
  .record(paramKey, z.string().max(256))
  .refine((record) => Object.keys(record).length <= 64);
const modeSchema = z.enum(['thrpt', 'avgt', 'sample', 'ss']);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema });
const selectionSchema = z.strictObject({
  benchmark: id,
  mode: modeSchema,
  params: paramsSchema.optional(),
  metricKey,
  units: id,
});
const scoreSchema = z.object({ score: z.number().finite(), scoreUnit: id });
// Ignore unrelated JMH metadata while retaining only bounded score records.
const resultSchema = z.object({
  benchmark: id,
  mode: modeSchema,
  params: paramsSchema.optional(),
  primaryMetric: z.object({ score: z.number().finite(), scoreUnit: id }).optional(),
  secondaryMetrics: z.record(id, scoreSchema).optional(),
});
const revisionSchema = z.strictObject({ revision: sha, results: z.array(resultSchema).max(1000) });
const bindingSchema = z.strictObject({
  baselineRevision: sha,
  reviewId: id,
  headSha: sha,
  findingId: id,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  source: z.enum(['test', 'runtime']),
  evidenceRef: id,
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  metricKey,
  units: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  reviewId: id,
  complete: z.boolean(),
  selection: selectionSchema,
  baseline: revisionSchema.optional(),
  current: revisionSchema.optional(),
  binding: bindingSchema,
});
type Result = z.infer<typeof resultSchema>;
type Selection = {
  benchmark: string;
  mode: z.infer<typeof modeSchema>;
  params: Record<string, string>;
  metricKey: string;
  units: string;
};
function entries(params: Record<string, string>): [string, string][] {
  return Object.keys(params)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => [key, params[key] ?? '']);
}
function metricId(selection: Selection): string {
  const payload = JSON.stringify([
    selection.benchmark,
    selection.mode,
    entries(selection.params),
    selection.metricKey,
  ]);
  return `jmh-secondary:${createHash('sha256').update(payload).digest('hex').slice(0, 32)}`;
}
function selectRow(results: Result[] | undefined, selection: Selection): Result | undefined {
  if (!results) return undefined;
  const expected = JSON.stringify(entries(selection.params));
  const expectedKeys = new Set(Object.keys(selection.params));
  const matches = results.filter((row) => {
    if (row.benchmark !== selection.benchmark || row.mode !== selection.mode) return false;
    const params = row.params ?? {};
    for (const key of Object.keys(params)) {
      if (!expectedKeys.has(key)) throw new Error(`PerfLens JMH unexpected parameter key: ${key}`);
    }
    return JSON.stringify(entries(params)) === expected;
  });
  if (matches.length > 1) throw new Error('PerfLens JMH ambiguous duplicate sample');
  return matches[0];
}

/** Offline adapter for one caller-selected exact JMH secondary metric key. */
export function assessPerfLensJmhSecondaryMetric(input: unknown) {
  const parsed = inputSchema.parse(input);
  const selection: Selection = {
    ...parsed.selection,
    params: parsed.selection.params ?? {},
  };
  if (parsed.binding.metricKey !== selection.metricKey)
    throw new Error('PerfLens JMH metric mismatch');
  if (parsed.binding.units !== selection.units) throw new Error('PerfLens JMH unit mismatch');
  const baselineRow = selectRow(parsed.baseline?.results, selection);
  const currentRow = selectRow(parsed.current?.results, selection);
  const baselineMetrics = baselineRow?.secondaryMetrics;
  const currentMetrics = currentRow?.secondaryMetrics;
  const baselineMetric =
    baselineMetrics && Object.hasOwn(baselineMetrics, selection.metricKey)
      ? baselineMetrics[selection.metricKey]
      : undefined;
  const currentMetric =
    currentMetrics && Object.hasOwn(currentMetrics, selection.metricKey)
      ? currentMetrics[selection.metricKey]
      : undefined;
  if (
    (baselineMetric && baselineMetric.scoreUnit !== selection.units) ||
    (currentMetric && currentMetric.scoreUnit !== selection.units)
  ) {
    throw new Error('PerfLens JMH unit mismatch');
  }
  const metric = metricId(selection);
  const measurements: {
    baseline?: { revision: string; metric: string; units: string; value: number };
    current?: { revision: string; metric: string; units: string; value: number };
  } = {};
  if (parsed.baseline && baselineMetric)
    measurements.baseline = {
      revision: parsed.baseline.revision,
      metric,
      units: baselineMetric.scoreUnit,
      value: baselineMetric.score,
    };
  if (parsed.current && currentMetric)
    measurements.current = {
      revision: parsed.current.revision,
      metric,
      units: currentMetric.scoreUnit,
      value: currentMetric.score,
    };
  const result = assessPerfLensComparison({
    scope: parsed.scope,
    finding: parsed.finding,
    reviewId: parsed.reviewId,
    complete: parsed.complete,
    measurements,
    binding: {
      baselineRevision: parsed.binding.baselineRevision,
      metric,
      units: parsed.binding.units,
      reviewId: parsed.binding.reviewId,
      headSha: parsed.binding.headSha,
      findingId: parsed.binding.findingId,
      outcome: parsed.binding.outcome,
      source: parsed.binding.source,
      evidenceRef: parsed.binding.evidenceRef,
      tool: 'jmh',
      origin: parsed.binding.origin,
      tier: parsed.binding.tier,
    },
  });
  return {
    evidenceLevel: result.evidenceLevel,
    evidenceRefs: result.evidenceRefs,
    card: result.card,
    summary: result.summary,
  };
}
