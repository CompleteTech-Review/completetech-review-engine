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

const FORBIDDEN_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PARAMS = 64;
const MAX_RESULTS = 1000;

const paramKeySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim() && !FORBIDDEN_PARAM_KEYS.has(value));

const paramValueSchema = z.string().max(256);

const paramsSchema = z
  .record(paramKeySchema, paramValueSchema)
  .refine((record) => Object.keys(record).length <= MAX_PARAMS);

const jmhModeSchema = z.enum(['thrpt', 'avgt', 'sample', 'ss']);

const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});

const findingSchema = z.strictObject({
  id,
  headSha: sha,
  evidenceLevel: EvidenceLevelSchema,
});

const selectionSchema = z.strictObject({
  benchmark: id,
  mode: jmhModeSchema,
  params: paramsSchema.optional(),
  units: id,
});

// Uses z.object (not strictObject) so sanitized JMH records containing ignored
// profiler or environment metadata (secondaryMetrics, jvm, jvmArgs, jdkVersion,
// vmName, vmVersion, jmhVersion, rawData) can be accepted without retaining or
// returning those fields.
const jmhResultSchema = z.object({
  benchmark: id,
  mode: jmhModeSchema,
  params: paramsSchema.optional(),
  primaryMetric: z.object({
    score: z.number().finite(),
    scoreUnit: id,
  }),
});

const revisionResultsSchema = z.strictObject({
  revision: sha,
  results: z.array(jmhResultSchema).max(MAX_RESULTS),
});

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
  units: id,
});

const inputCoreSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  reviewId: id,
  complete: z.boolean(),
  selection: selectionSchema,
  baseline: revisionResultsSchema.optional(),
  current: revisionResultsSchema.optional(),
});

const inputSchema = inputCoreSchema.extend({
  binding: bindingSchema,
});

const attestationSchema = bindingSchema.omit({ units: true }).extend({
  benchmark: id,
  mode: jmhModeSchema,
  params: paramsSchema.optional(),
  units: id,
});

const strictInputSchema = inputCoreSchema.extend({
  attestation: attestationSchema,
});

type JmhResult = z.infer<typeof jmhResultSchema>;
type JmhSelection = {
  benchmark: string;
  mode: z.infer<typeof jmhModeSchema>;
  params: Record<string, string>;
  units: string;
};

function canonicalEntries(params: Record<string, string>): [string, string][] {
  return Object.keys(params)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => [key, params[key] ?? '']);
}

function canonicalParamsKey(params: Record<string, string>): string {
  return JSON.stringify(canonicalEntries(params));
}

function metricIdFor(selection: JmhSelection): string {
  const payload = JSON.stringify([
    selection.benchmark,
    selection.mode,
    canonicalEntries(selection.params),
  ]);
  const digest = createHash('sha256').update(payload).digest('hex').slice(0, 32);
  return `jmh:${selection.mode}:${digest}`;
}

function selectSinglePrimaryMetric(
  results: JmhResult[] | undefined,
  selection: JmhSelection,
): JmhResult | undefined {
  if (!results) return undefined;

  const expectedKeys = new Set(Object.keys(selection.params));
  const expectedParamsKey = canonicalParamsKey(selection.params);
  const matches: JmhResult[] = [];

  for (const sample of results) {
    if (sample.benchmark !== selection.benchmark || sample.mode !== selection.mode) {
      continue;
    }

    const sampleParams = sample.params ?? {};
    for (const key of Object.keys(sampleParams)) {
      if (!expectedKeys.has(key)) {
        throw new Error(`PerfLens JMH unexpected parameter key: ${key}`);
      }
    }

    if (canonicalParamsKey(sampleParams) === expectedParamsKey) {
      matches.push(sample);
    }
  }

  if (matches.length > 1) {
    throw new Error('PerfLens JMH ambiguous duplicate sample');
  }

  return matches[0];
}

/**
 * Private offline adapter that selects one baseline and one current primary
 * metric from sanitized JMH JSON results and delegates to
 * `assessPerfLensComparison`.
 *
 * The caller supplies the independent benchmark/mode/parameter/unit selector,
 * verified comparison outcome and finding binding. Scores are never compared
 * against a threshold, Java is never executed, and no profiler output or
 * environment metadata is returned.
 */
export function assessPerfLensJmhComparison(input: unknown) {
  const parsed = inputSchema.parse(input);
  const selection: JmhSelection = {
    benchmark: parsed.selection.benchmark,
    mode: parsed.selection.mode,
    params: parsed.selection.params ?? {},
    units: parsed.selection.units,
  };

  if (parsed.binding.units !== selection.units) {
    throw new Error('PerfLens JMH unit mismatch');
  }

  const baselineSample = selectSinglePrimaryMetric(parsed.baseline?.results, selection);
  const currentSample = selectSinglePrimaryMetric(parsed.current?.results, selection);

  if (
    (baselineSample && baselineSample.primaryMetric.scoreUnit !== selection.units) ||
    (currentSample && currentSample.primaryMetric.scoreUnit !== selection.units)
  ) {
    throw new Error('PerfLens JMH unit mismatch');
  }

  const metric = metricIdFor(selection);
  const measurements: {
    baseline?: { revision: string; metric: string; units: string; value: number };
    current?: { revision: string; metric: string; units: string; value: number };
  } = {};

  if (parsed.baseline && baselineSample) {
    measurements.baseline = {
      revision: parsed.baseline.revision,
      metric,
      units: baselineSample.primaryMetric.scoreUnit,
      value: baselineSample.primaryMetric.score,
    };
  }

  if (parsed.current && currentSample) {
    measurements.current = {
      revision: parsed.current.revision,
      metric,
      units: currentSample.primaryMetric.scoreUnit,
      value: currentSample.primaryMetric.score,
    };
  }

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

/**
 * Internal entry point for independently supplied JMH outcome attestations.
 * The attestation must name the exact selected benchmark configuration before
 * its outcome can be passed to the legacy comparison adapter.
 */
export function assessPerfLensJmhComparisonWithAttestation(input: unknown) {
  const parsed = strictInputSchema.parse(input);
  const selectionParams = parsed.selection.params ?? {};
  const attestedParams = parsed.attestation.params ?? {};

  if (
    parsed.attestation.benchmark !== parsed.selection.benchmark ||
    parsed.attestation.mode !== parsed.selection.mode ||
    canonicalParamsKey(attestedParams) !== canonicalParamsKey(selectionParams) ||
    parsed.attestation.units !== parsed.selection.units
  ) {
    throw new Error('PerfLens JMH attestation does not match selection');
  }

  const { attestation, ...core } = parsed;
  return assessPerfLensJmhComparison({
    ...core,
    binding: {
      baselineRevision: attestation.baselineRevision,
      reviewId: attestation.reviewId,
      headSha: attestation.headSha,
      findingId: attestation.findingId,
      outcome: attestation.outcome,
      source: attestation.source,
      evidenceRef: attestation.evidenceRef,
      origin: attestation.origin,
      tier: attestation.tier,
      units: attestation.units,
    },
  });
}
