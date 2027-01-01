import type { EvidenceLevel } from '@ctr/core';
import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { assessPerfLensJmhComparison } from './perflens-jmh-comparisons.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());

const FORBIDDEN_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PARAMS = 64;
const MAX_RESULTS = 1000;
const MAX_SELECTIONS = 256;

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
// profiler or environment metadata are accepted without retaining or returning them.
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

const attestationSchema = z.strictObject({
  selection: selectionSchema,
  binding: bindingSchema,
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  reviewId: id,
  complete: z.boolean(),
  expectedSelections: z.array(selectionSchema).min(1).max(MAX_SELECTIONS),
  baseline: revisionResultsSchema.optional(),
  current: revisionResultsSchema.optional(),
  attestations: z.array(attestationSchema).max(MAX_SELECTIONS),
});

type JmhMode = z.infer<typeof jmhModeSchema>;
type JmhResult = z.infer<typeof jmhResultSchema>;
type JmhBinding = z.infer<typeof bindingSchema>;

interface CanonicalSelection {
  benchmark: string;
  mode: JmhMode;
  params: Record<string, string>;
  units: string;
}

export type JmhPairObservationStatus = 'both' | 'baseline_only' | 'head_only' | 'neither';

export interface JmhMatrixCoverageEntry {
  selection: CanonicalSelection;
  selectionKey: string;
  status: JmhPairObservationStatus;
  baselineObserved: boolean;
  headObserved: boolean;
  attested: boolean;
  unitMismatch: boolean;
  comparison: {
    evidenceLevel: EvidenceLevel;
    evidenceRefs: string[];
    card: string;
    summary: string;
  } | null;
}

export interface JmhMatrixCoverageResult {
  complete: boolean;
  expectedCount: number;
  observedBothCount: number;
  baselineOnlyCount: number;
  headOnlyCount: number;
  neitherCount: number;
  missingPairCount: number;
  unitMismatchCount: number;
  entries: JmhMatrixCoverageEntry[];
  summary: string;
}

function canonicalEntries(params: Record<string, string>): [string, string][] {
  return Object.keys(params)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => [key, params[key] ?? '']);
}

function normalizeParams(params: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(canonicalEntries(params ?? {}));
}

function comboKey(benchmark: string, mode: JmhMode, params: Record<string, string>): string {
  return JSON.stringify([benchmark, mode, canonicalEntries(params)]);
}

function selectionKey(selection: CanonicalSelection): string {
  return JSON.stringify([
    selection.benchmark,
    selection.mode,
    canonicalEntries(selection.params),
    selection.units,
  ]);
}

function indexReport(
  report: z.infer<typeof revisionResultsSchema> | undefined,
): Map<string, JmhResult[]> {
  const byCombo = new Map<string, JmhResult[]>();
  if (!report) return byCombo;

  const seenExact = new Set<string>();
  for (const row of report.results) {
    const params = normalizeParams(row.params);
    const cKey = comboKey(row.benchmark, row.mode, params);
    const exactKey = JSON.stringify([cKey, row.primaryMetric.scoreUnit]);
    if (seenExact.has(exactKey)) {
      throw new Error('PerfLens JMH ambiguous duplicate sample');
    }
    seenExact.add(exactKey);

    const bucket = byCombo.get(cKey);
    if (bucket) {
      bucket.push(row);
    } else {
      byCombo.set(cKey, [row]);
    }
  }

  return byCombo;
}

/**
 * Private offline checker that reports coverage for a bounded explicit roster of
 * expected JMH benchmark parameter selections across authorized baseline and
 * head reports.
 *
 * Matched pairs with an exact selection attestation are delegated to
 * `assessPerfLensJmhComparison`, which remains solely responsible for binding
 * checks and evidence promotion. Sibling parameter attestations are never
 * reused for missing or mismatched pairs. Raw profiler data, environment
 * metadata, and live benchmark execution are excluded, and no regression
 * threshold is introduced.
 */
export function assessJmhParameterMatrixCoverage(input: unknown): JmhMatrixCoverageResult {
  const parsed = inputSchema.parse(input);
  if (parsed.finding.headSha !== parsed.scope.headSha) {
    throw new Error('PerfLens CI scope mismatch');
  }

  const expectedSeen = new Set<string>();
  const expected: CanonicalSelection[] = [];
  for (const rawSelection of parsed.expectedSelections) {
    const canonical: CanonicalSelection = {
      benchmark: rawSelection.benchmark,
      mode: rawSelection.mode,
      params: normalizeParams(rawSelection.params),
      units: rawSelection.units,
    };
    const key = selectionKey(canonical);
    if (expectedSeen.has(key)) {
      throw new Error('PerfLens JMH duplicate expected selection');
    }
    expectedSeen.add(key);
    expected.push(canonical);
  }

  const attestationMap = new Map<string, JmhBinding>();
  for (const entry of parsed.attestations) {
    const canonical: CanonicalSelection = {
      benchmark: entry.selection.benchmark,
      mode: entry.selection.mode,
      params: normalizeParams(entry.selection.params),
      units: entry.selection.units,
    };
    if (entry.binding.units !== canonical.units) {
      throw new Error('PerfLens JMH unit mismatch');
    }
    const key = selectionKey(canonical);
    if (attestationMap.has(key)) {
      throw new Error('PerfLens JMH duplicate attestation');
    }
    attestationMap.set(key, entry.binding);
  }

  const baselineIndex = indexReport(parsed.baseline);
  const currentIndex = indexReport(parsed.current);

  let observedBothCount = 0;
  let baselineOnlyCount = 0;
  let headOnlyCount = 0;
  let neitherCount = 0;
  let unitMismatchCount = 0;

  const entries: JmhMatrixCoverageEntry[] = expected.map((selection) => {
    const cKey = comboKey(selection.benchmark, selection.mode, selection.params);
    const sKey = selectionKey(selection);
    const baseBucket = baselineIndex.get(cKey) ?? [];
    const headBucket = currentIndex.get(cKey) ?? [];

    const baselineMatch = baseBucket.find((row) => row.primaryMetric.scoreUnit === selection.units);
    const currentMatch = headBucket.find((row) => row.primaryMetric.scoreUnit === selection.units);
    const unitMismatch =
      baseBucket.some((row) => row.primaryMetric.scoreUnit !== selection.units) ||
      headBucket.some((row) => row.primaryMetric.scoreUnit !== selection.units);

    const baselineObserved = Boolean(baselineMatch);
    const headObserved = Boolean(currentMatch);
    let status: JmhPairObservationStatus;
    if (baselineObserved && headObserved) {
      status = 'both';
      observedBothCount += 1;
    } else if (baselineObserved) {
      status = 'baseline_only';
      baselineOnlyCount += 1;
    } else if (headObserved) {
      status = 'head_only';
      headOnlyCount += 1;
    } else {
      status = 'neither';
      neitherCount += 1;
    }

    if (unitMismatch) {
      unitMismatchCount += 1;
    }

    const binding = attestationMap.get(sKey);
    let comparison: JmhMatrixCoverageEntry['comparison'] = null;
    if (
      status === 'both' &&
      !unitMismatch &&
      baselineMatch &&
      currentMatch &&
      parsed.baseline &&
      parsed.current &&
      binding
    ) {
      comparison = assessPerfLensJmhComparison({
        scope: parsed.scope,
        finding: parsed.finding,
        reviewId: parsed.reviewId,
        complete: parsed.complete,
        selection,
        baseline: {
          revision: parsed.baseline.revision,
          results: [baselineMatch],
        },
        current: {
          revision: parsed.current.revision,
          results: [currentMatch],
        },
        binding,
      });
    }

    return {
      selection: {
        benchmark: selection.benchmark,
        mode: selection.mode,
        params: { ...selection.params },
        units: selection.units,
      },
      selectionKey: sKey,
      status,
      baselineObserved,
      headObserved,
      attested: Boolean(binding),
      unitMismatch,
      comparison,
    };
  });

  const missingPairCount = baselineOnlyCount + headOnlyCount + neitherCount;
  const complete = parsed.complete && missingPairCount === 0 && unitMismatchCount === 0;
  const summary =
    (complete
      ? `JMH parameter matrix coverage: ${observedBothCount}/${expected.length} pairs observed on both sides (${baselineOnlyCount} baseline only, ${headOnlyCount} head only, ${neitherCount} neither).`
      : `JMH parameter matrix coverage is incomplete: ${observedBothCount}/${expected.length} pairs observed on both sides (${baselineOnlyCount} baseline only, ${headOnlyCount} head only, ${neitherCount} neither).`) +
    (unitMismatchCount > 0 ? ` Unit mismatches: ${unitMismatchCount}.` : '');

  return {
    complete,
    expectedCount: expected.length,
    observedBothCount,
    baselineOnlyCount,
    headOnlyCount,
    neitherCount,
    missingPairCount,
    unitMismatchCount,
    entries,
    summary,
  };
}
