/** Checks whether normalized alert test fixtures still supply required exact input samples. */
export const PROMETHEUS_ALERT_TEST_SERIES_GAPS_VERSION = '1.0.0';

const MAX_REQUIREMENTS = 10_000;
const MAX_SERIES = 10_000;
const MAX_RUNS_PER_SERIES = 10_000;
const MAX_LABELS = 128;
const MAX_TEXT = 1_024;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert test series gap input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const safeLabelValue = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT;
const safeNonNegInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const safePosInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

export type PrometheusSeriesSampleValue =
  | { readonly kind: 'value'; readonly value: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'stale' };

export interface PrometheusSeriesRun {
  readonly sample: PrometheusSeriesSampleValue;
  /** Number of consecutive sample slots in this run (positive safe integer). */
  readonly count: number;
}

export interface PrometheusAlertFixtureSeries {
  readonly testId: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  /** Timestamp of the first slot in nonnegative safe integer milliseconds. */
  readonly startMs: number;
  /** Sample interval between consecutive slots in positive safe integer milliseconds. */
  readonly intervalMs: number;
  /** Compact run-length encoded sample timeline; never expanded into per-slot arrays. */
  readonly runs: readonly PrometheusSeriesRun[];
}

export interface PrometheusAlertFixtureInventory {
  /** False when the caller supplied only a partial snapshot of fixture series. */
  readonly complete: boolean;
  readonly series: readonly PrometheusAlertFixtureSeries[];
}

export interface PrometheusSeriesDependencyRequirement {
  readonly id: string;
  readonly testId: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  /** Declared evaluation instant in nonnegative safe integer milliseconds. */
  readonly evaluationAtMs: number;
  /**
   * True only when the caller identified this as a direct series dependency with an exact
   * sample requirement at evaluationAtMs. False is reported as unsupported_expression.
   */
  readonly exactDirectDependency: boolean;
}

export interface PrometheusAlertTestSeriesGapsInput {
  readonly requirements: readonly PrometheusSeriesDependencyRequirement[];
  readonly before: PrometheusAlertFixtureInventory;
  readonly after: PrometheusAlertFixtureInventory;
}

export type PrometheusSeriesSlotStatus =
  | 'present'
  | 'missing'
  | 'stale'
  | 'after_end'
  | 'before_start'
  | 'misaligned'
  | 'absent'
  | 'unknown'
  | 'ambiguous'
  | 'not_evaluated';

export type PrometheusSeriesGapOutcome =
  | 'retained'
  | 'lost'
  | 'already_unmet'
  | 'gained'
  | 'ambiguous_identity'
  | 'inconclusive_partial_inventory'
  | 'unsupported_expression';

export type PrometheusSeriesLossReason =
  | 'explicit_missing'
  | 'stale_marker'
  | 'shortened_series'
  | 'before_series_start'
  | 'interval_misaligned'
  | 'series_removed';

export interface PrometheusSeriesGapResult {
  readonly id: string;
  readonly testId: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly evaluationAtMs: number;
  readonly beforeStatus: PrometheusSeriesSlotStatus;
  readonly afterStatus: PrometheusSeriesSlotStatus;
  readonly beforeValue: number | null;
  readonly afterValue: number | null;
  readonly outcome: PrometheusSeriesGapOutcome;
  readonly reason: PrometheusSeriesLossReason | null;
}

export interface PrometheusAlertTestSeriesGapsReport {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_SERIES_GAPS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly promtoolExecuted: false;
  readonly status: 'complete' | 'inconclusive';
  readonly results: readonly PrometheusSeriesGapResult[];
}

interface NormalizedRun {
  readonly sample: PrometheusSeriesSampleValue;
  readonly count: bigint;
}

interface NormalizedSeries {
  readonly startMs: bigint;
  readonly intervalMs: bigint;
  readonly runs: readonly NormalizedRun[];
}

interface LookupResult {
  readonly status: PrometheusSeriesSlotStatus;
  readonly value: number | null;
}

function canonicalizeLabels(raw: unknown): {
  readonly record: Readonly<Record<string, string>>;
  readonly key: string;
} {
  if (!record(raw)) return invalid();
  const keys = Object.keys(raw);
  if (keys.length > MAX_LABELS) return invalid();
  keys.sort(compare);
  const canonical: Record<string, string> = {};
  const entries: Array<[string, string]> = [];
  for (const key of keys) {
    if (!safeText(key)) return invalid();
    const value = raw[key];
    if (!safeLabelValue(value)) return invalid();
    canonical[key] = value;
    entries.push([key, value]);
  }
  return { record: canonical, key: JSON.stringify(entries) };
}

function identityKey(testId: string, metric: string, canonicalLabelsKey: string): string {
  return JSON.stringify([testId, metric, canonicalLabelsKey]);
}

function normalizeSample(raw: unknown): PrometheusSeriesSampleValue {
  if (!record(raw)) return invalid();
  if (raw.kind === 'missing') return { kind: 'missing' };
  if (raw.kind === 'stale') return { kind: 'stale' };
  if (raw.kind === 'value' && typeof raw.value === 'number' && Number.isFinite(raw.value)) {
    return { kind: 'value', value: Object.is(raw.value, -0) ? 0 : raw.value };
  }
  return invalid();
}

function indexInventory(raw: unknown): {
  readonly complete: boolean;
  readonly byIdentity: ReadonlyMap<string, readonly NormalizedSeries[]>;
} {
  if (!record(raw) || typeof raw.complete !== 'boolean' || !Array.isArray(raw.series)) {
    return invalid();
  }
  if (raw.series.length > MAX_SERIES) return invalid();
  const byIdentity = new Map<string, NormalizedSeries[]>();
  for (const item of raw.series) {
    if (
      !record(item) ||
      !safeText(item.testId) ||
      !safeText(item.metric) ||
      !safeNonNegInt(item.startMs) ||
      !safePosInt(item.intervalMs) ||
      !Array.isArray(item.runs) ||
      item.runs.length > MAX_RUNS_PER_SERIES
    ) {
      return invalid();
    }
    const labels = canonicalizeLabels(item.labels);
    const runs: NormalizedRun[] = [];
    for (const run of item.runs) {
      if (!record(run) || !safePosInt(run.count)) return invalid();
      runs.push({
        sample: normalizeSample(run.sample),
        count: BigInt(run.count),
      });
    }
    const key = identityKey(item.testId, item.metric, labels.key);
    const bucket = byIdentity.get(key) ?? [];
    bucket.push({
      startMs: BigInt(item.startMs),
      intervalMs: BigInt(item.intervalMs),
      runs,
    });
    byIdentity.set(key, bucket);
  }
  return { complete: raw.complete, byIdentity };
}

function lookupSlot(
  inventory: {
    readonly complete: boolean;
    readonly byIdentity: ReadonlyMap<string, readonly NormalizedSeries[]>;
  },
  key: string,
  evaluationAtMs: bigint,
): LookupResult {
  const matches = inventory.byIdentity.get(key);
  if (!matches || matches.length === 0) {
    return { status: inventory.complete ? 'absent' : 'unknown', value: null };
  }
  if (matches.length > 1) {
    return { status: 'ambiguous', value: null };
  }
  const series = matches[0]!;
  if (evaluationAtMs < series.startMs) {
    return { status: 'before_start', value: null };
  }
  const offset = evaluationAtMs - series.startMs;
  if (offset % series.intervalMs !== 0n) {
    return { status: 'misaligned', value: null };
  }
  const targetIndex = offset / series.intervalMs;
  let cursor = 0n;
  for (const run of series.runs) {
    const next = cursor + run.count;
    if (targetIndex < next) {
      if (run.sample.kind === 'value') {
        return { status: 'present', value: run.sample.value };
      }
      if (run.sample.kind === 'missing') {
        return { status: 'missing', value: null };
      }
      return { status: 'stale', value: null };
    }
    cursor = next;
  }
  return { status: 'after_end', value: null };
}

function lossReason(status: PrometheusSeriesSlotStatus): PrometheusSeriesLossReason | null {
  switch (status) {
    case 'missing':
      return 'explicit_missing';
    case 'stale':
      return 'stale_marker';
    case 'after_end':
      return 'shortened_series';
    case 'before_start':
      return 'before_series_start';
    case 'misaligned':
      return 'interval_misaligned';
    case 'absent':
      return 'series_removed';
    default:
      return null;
  }
}

/**
 * Compares before/after normalized alert test fixture timelines for caller-identified direct
 * series dependencies with exact sample requirements. It does not parse YAML, infer PromQL
 * lookback behaviour, or execute promtool.
 */
export function comparePrometheusAlertTestSeriesGaps(
  input: PrometheusAlertTestSeriesGapsInput,
): PrometheusAlertTestSeriesGapsReport {
  if (
    !record(input) ||
    !Array.isArray(input.requirements) ||
    input.requirements.length > MAX_REQUIREMENTS
  ) {
    return invalid();
  }

  const before = indexInventory(input.before);
  const after = indexInventory(input.after);
  const seenIds = new Set<string>();
  const results: PrometheusSeriesGapResult[] = [];
  let hasInconclusive = false;

  for (const req of input.requirements) {
    if (
      !record(req) ||
      !safeText(req.id) ||
      !safeText(req.testId) ||
      !safeText(req.metric) ||
      !safeNonNegInt(req.evaluationAtMs) ||
      typeof req.exactDirectDependency !== 'boolean'
    ) {
      return invalid();
    }
    if (seenIds.has(req.id)) return invalid();
    seenIds.add(req.id);

    const labels = canonicalizeLabels(req.labels);

    if (!req.exactDirectDependency) {
      hasInconclusive = true;
      results.push({
        id: req.id,
        testId: req.testId,
        metric: req.metric,
        labels: labels.record,
        evaluationAtMs: req.evaluationAtMs,
        beforeStatus: 'not_evaluated',
        afterStatus: 'not_evaluated',
        beforeValue: null,
        afterValue: null,
        outcome: 'unsupported_expression',
        reason: null,
      });
      continue;
    }

    const key = identityKey(req.testId, req.metric, labels.key);
    const evalMs = BigInt(req.evaluationAtMs);
    const prior = lookupSlot(before, key, evalMs);
    const current = lookupSlot(after, key, evalMs);

    let outcome: PrometheusSeriesGapOutcome;
    let reason: PrometheusSeriesLossReason | null = null;
    if (prior.status === 'ambiguous' || current.status === 'ambiguous') {
      outcome = 'ambiguous_identity';
      hasInconclusive = true;
    } else if (prior.status === 'unknown' || current.status === 'unknown') {
      outcome = 'inconclusive_partial_inventory';
      hasInconclusive = true;
    } else if (prior.status === 'present' && current.status === 'present') {
      outcome = 'retained';
    } else if (prior.status === 'present') {
      outcome = 'lost';
      reason = lossReason(current.status);
    } else if (current.status === 'present') {
      outcome = 'gained';
    } else {
      outcome = 'already_unmet';
    }

    results.push({
      id: req.id,
      testId: req.testId,
      metric: req.metric,
      labels: labels.record,
      evaluationAtMs: req.evaluationAtMs,
      beforeStatus: prior.status,
      afterStatus: current.status,
      beforeValue: prior.value,
      afterValue: current.value,
      outcome,
      reason,
    });
  }

  results.sort(
    (a, b) => compare(a.testId, b.testId) || compare(a.metric, b.metric) || compare(a.id, b.id),
  );

  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_SERIES_GAPS_VERSION,
    evidenceCeiling: 'static_tool',
    promtoolExecuted: false,
    status: hasInconclusive ? 'inconclusive' : 'complete',
    results,
  };
}
