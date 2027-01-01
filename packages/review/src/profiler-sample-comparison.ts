import { createHash } from 'node:crypto';
import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPerfLensCi, assessPerfLensComparison } from './perf-lens-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());

const windowSchema = z
  .strictObject({
    durationMs: z.number().finite().positive(),
    startMs: z.number().finite().nonnegative().optional(),
    endMs: z.number().finite().nonnegative().optional(),
  })
  .refine(
    (window) =>
      (window.startMs === undefined && window.endMs === undefined) ||
      (window.startMs !== undefined && window.endMs !== undefined && window.endMs > window.startMs),
    'Observation window startMs and endMs must both be provided with endMs > startMs',
  );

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

const profilerSampleSchema = z.strictObject({
  workload: id,
  targetKind: z.enum(['stack', 'symbol']),
  target: id,
  captureMethod: id,
  units: id,
  window: windowSchema,
  revision: sha,
  sampleCount: z.number().int().nonnegative().safe(),
  value: z.number().finite().nonnegative(),
});

const profilerSampleSetSchema = z.strictObject({
  id,
  baseline: profilerSampleSchema.optional(),
  current: profilerSampleSchema.optional(),
});

const executionAttestationSchema = z.strictObject({
  verified: z.boolean(),
  verifierId: id,
  attestedAt: z.iso.datetime(),
});

const profilerBindingSchema = z.strictObject({
  baselineRevision: sha,
  headSha: sha,
  reviewId: id,
  findingId: id,
  workload: id,
  targetKind: z.enum(['stack', 'symbol']),
  target: id,
  captureMethod: id,
  units: id,
  window: windowSchema,
  sampleSetId: id.optional(),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  source: z.enum(['test', 'runtime']),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  evidenceRef: id,
  executionAttestation: executionAttestationSchema,
});

export const ProfilerSampleComparisonInputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  reviewId: id,
  complete: z.boolean(),
  sampleSets: z.array(profilerSampleSetSchema).max(100),
  binding: profilerBindingSchema,
});

export type ProfilerSampleComparisonInput = z.infer<typeof ProfilerSampleComparisonInputSchema>;

export type ProfilerComparisonStatus =
  | 'matched'
  | 'unavailable'
  | 'incomplete_pair'
  | 'competing_sample_sets'
  | 'unattested'
  | 'workload_mismatch'
  | 'target_mismatch'
  | 'capture_method_mismatch'
  | 'units_mismatch'
  | 'window_mismatch'
  | 'revision_mismatch'
  | 'finding_mismatch'
  | 'passed'
  | 'inconclusive';

export interface ProfilerSampleComparisonResult {
  status: ProfilerComparisonStatus;
  evidenceLevel: ReturnType<typeof assessPerfLensCi>['evidenceLevel'];
  evidenceRefs: string[];
  card: string;
  summary: string;
}

type ProfilerSample = z.infer<typeof profilerSampleSchema>;
type ProfilerBinding = z.infer<typeof profilerBindingSchema>;

function profilerMetricKey(params: {
  workload: string;
  targetKind: 'stack' | 'symbol';
  target: string;
  captureMethod: string;
  durationMs: number;
}): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        params.workload,
        params.targetKind,
        params.target,
        params.captureMethod,
        params.durationMs,
      ]),
    )
    .digest('hex');
  return `profiler:${digest}`;
}

function inconclusiveResult(
  input: ProfilerSampleComparisonInput,
  status: ProfilerComparisonStatus,
): ProfilerSampleComparisonResult {
  const assessed = assessPerfLensCi({
    scope: input.scope,
    finding: input.finding,
    complete: input.complete,
    evidence: [
      {
        ...input.scope,
        findingId: input.finding.id,
        tool: 'profiler',
        origin: input.binding.origin,
        tier: input.binding.tier,
        source: input.binding.source,
        outcome: 'inconclusive',
        evidenceRef: input.binding.evidenceRef,
      },
    ],
  });
  return { status, ...assessed };
}

function checkSamplePairMismatch(
  input: ProfilerSampleComparisonInput,
  baseline: ProfilerSample,
  current: ProfilerSample,
  binding: ProfilerBinding,
): ProfilerComparisonStatus | undefined {
  if (binding.reviewId !== input.reviewId || binding.findingId !== input.finding.id) {
    return 'finding_mismatch';
  }
  if (
    binding.headSha !== input.scope.headSha ||
    current.revision !== input.scope.headSha ||
    baseline.revision !== binding.baselineRevision
  ) {
    return 'revision_mismatch';
  }
  if (baseline.workload !== current.workload || baseline.workload !== binding.workload) {
    return 'workload_mismatch';
  }
  if (
    baseline.targetKind !== current.targetKind ||
    baseline.targetKind !== binding.targetKind ||
    baseline.target !== current.target ||
    baseline.target !== binding.target
  ) {
    return 'target_mismatch';
  }
  if (
    baseline.captureMethod !== current.captureMethod ||
    baseline.captureMethod !== binding.captureMethod
  ) {
    return 'capture_method_mismatch';
  }
  if (baseline.units !== current.units || baseline.units !== binding.units) {
    return 'units_mismatch';
  }
  if (
    baseline.window.durationMs !== current.window.durationMs ||
    baseline.window.durationMs !== binding.window.durationMs
  ) {
    return 'window_mismatch';
  }
  if (!binding.executionAttestation.verified) {
    return 'unattested';
  }
  return undefined;
}

/**
 * Assess a caller-normalized pair of profiler samples offline and delegate ranking
 * and card/summary wording to `assessPerfLensComparison`.
 *
 * The caller supplies the trusted binding, comparison outcome verdict, and execution
 * attestation. This helper does not parse raw traces, run profilers, perform network
 * calls, convert units, or introduce thresholds. A higher sample count alone never
 * proves reproduction.
 */
export function assessProfilerSampleComparison(input: unknown): ProfilerSampleComparisonResult {
  const parsed = ProfilerSampleComparisonInputSchema.parse(input);
  const { scope, finding, reviewId, complete, sampleSets, binding } = parsed;

  if (finding.headSha !== scope.headSha) {
    throw new Error('PerfLens CI scope mismatch');
  }

  if (sampleSets.length === 0) {
    const assessed = assessPerfLensCi({ scope, finding, complete, evidence: [] });
    return { status: 'unavailable', ...assessed };
  }

  const seenIds = new Set<string>();
  for (const sampleSet of sampleSets) {
    if (seenIds.has(sampleSet.id)) {
      return inconclusiveResult(parsed, 'competing_sample_sets');
    }
    seenIds.add(sampleSet.id);
  }

  const candidates = binding.sampleSetId
    ? sampleSets.filter((sampleSet) => sampleSet.id === binding.sampleSetId)
    : sampleSets;

  if (candidates.length === 0) {
    const assessed = assessPerfLensCi({ scope, finding, complete, evidence: [] });
    return { status: 'unavailable', ...assessed };
  }

  if (candidates.length > 1) {
    return inconclusiveResult(parsed, 'competing_sample_sets');
  }

  const selected = candidates[0]!;
  const bindingMetric = profilerMetricKey({
    workload: binding.workload,
    targetKind: binding.targetKind,
    target: binding.target,
    captureMethod: binding.captureMethod,
    durationMs: binding.window.durationMs,
  });

  if (!selected.baseline || !selected.current) {
    const assessed = assessPerfLensComparison({
      scope,
      finding,
      reviewId,
      complete: false,
      measurements: {},
      binding: {
        baselineRevision: binding.baselineRevision,
        metric: bindingMetric,
        units: binding.units,
        reviewId: binding.reviewId,
        headSha: binding.headSha,
        findingId: binding.findingId,
        outcome: 'inconclusive',
        source: binding.source,
        evidenceRef: binding.evidenceRef,
        tool: 'profiler',
        origin: binding.origin,
        tier: binding.tier,
      },
    });
    return { status: 'incomplete_pair', ...assessed };
  }

  const mismatch = checkSamplePairMismatch(parsed, selected.baseline, selected.current, binding);
  if (mismatch) {
    return inconclusiveResult(parsed, mismatch);
  }

  const baselineMetric = profilerMetricKey({
    workload: selected.baseline.workload,
    targetKind: selected.baseline.targetKind,
    target: selected.baseline.target,
    captureMethod: selected.baseline.captureMethod,
    durationMs: selected.baseline.window.durationMs,
  });
  const currentMetric = profilerMetricKey({
    workload: selected.current.workload,
    targetKind: selected.current.targetKind,
    target: selected.current.target,
    captureMethod: selected.current.captureMethod,
    durationMs: selected.current.window.durationMs,
  });

  const assessed = assessPerfLensComparison({
    scope,
    finding,
    reviewId,
    complete,
    measurements: {
      baseline: {
        revision: selected.baseline.revision,
        metric: baselineMetric,
        units: selected.baseline.units,
        value: selected.baseline.value,
      },
      current: {
        revision: selected.current.revision,
        metric: currentMetric,
        units: selected.current.units,
        value: selected.current.value,
      },
    },
    binding: {
      baselineRevision: binding.baselineRevision,
      metric: bindingMetric,
      units: binding.units,
      reviewId: binding.reviewId,
      headSha: binding.headSha,
      findingId: binding.findingId,
      outcome: binding.outcome,
      source: binding.source,
      evidenceRef: binding.evidenceRef,
      tool: 'profiler',
      origin: binding.origin,
      tier: binding.tier,
    },
  });

  const status: ProfilerComparisonStatus =
    binding.outcome === 'reproduced' ? 'matched' : binding.outcome;
  return { status, ...assessed };
}
