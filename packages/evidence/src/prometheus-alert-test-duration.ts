/** Checks caller-linked Prometheus test evaluations against supplied sample horizons. */
export const PROMETHEUS_ALERT_TEST_DURATION_VERSION = '1.0.0';

const MAX_TESTS = 10_000;
const MAX_SERIES = 20_000;
const MAX_EVALUATIONS = 20_000;
const MAX_DIAGNOSTICS = 20_000;
const MAX_TEXT = 1_024;

export interface PrometheusAlertTestSeriesInput {
  readonly id: string;
  readonly availability: 'supplied' | 'incomplete' | 'absent';
  /** Number of normalized samples for a supplied series. */
  readonly sampleCount?: number;
}

export interface PrometheusAlertTestEvaluationInput {
  readonly offsetMs: number;
  /** Series IDs the caller links to this evaluation and requires for horizon coverage. */
  readonly requiredSeries: readonly string[];
}

export interface PrometheusAlertTestDurationCase {
  readonly id: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly startMs: number;
  readonly sampleIntervalMs: number;
  readonly series: readonly PrometheusAlertTestSeriesInput[];
  readonly evaluations: readonly PrometheusAlertTestEvaluationInput[];
}

export interface PrometheusAlertTestDurationInput {
  readonly cases: readonly PrometheusAlertTestDurationCase[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert test duration input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const safePath = (value: unknown): value is string =>
  safeText(value) &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const safeMs = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * Compares explicit evaluation instants with caller-linked series horizons. The projection
 * identifies supplied, incomplete, absent, and unassociated inputs without evaluating rules.
 */
export function comparePrometheusAlertTestDuration(input: PrometheusAlertTestDurationInput) {
  if (!record(input) || !Array.isArray(input.cases) || input.cases.length > MAX_TESTS)
    return invalid();
  let totalSeries = 0;
  let totalEvaluations = 0;
  let totalAssociations = 0;
  const caseIds = new Set<string>();
  const cases = input.cases.map((item) => {
    if (
      !record(item) ||
      !safeText(item.id) ||
      !record(item.source) ||
      !safePath(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1 ||
      !safeMs(item.startMs) ||
      !safeMs(item.sampleIntervalMs) ||
      item.sampleIntervalMs === 0 ||
      !Array.isArray(item.series) ||
      !Array.isArray(item.evaluations)
    )
      return invalid();
    if (caseIds.has(item.id)) return invalid();
    caseIds.add(item.id);
    totalSeries += item.series.length;
    totalEvaluations += item.evaluations.length;
    if (totalSeries > MAX_SERIES || totalEvaluations > MAX_EVALUATIONS) return invalid();
    const seriesById = new Map<string, PrometheusAlertTestSeriesInput>();
    for (const series of item.series) {
      if (
        !record(series) ||
        !safeText(series.id) ||
        (series.availability !== 'supplied' &&
          series.availability !== 'incomplete' &&
          series.availability !== 'absent')
      )
        return invalid();
      if (seriesById.has(series.id)) return invalid();
      if (series.availability === 'supplied') {
        if (!Number.isSafeInteger(series.sampleCount) || (series.sampleCount as number) < 1)
          return invalid();
      } else if (series.sampleCount !== undefined) return invalid();
      seriesById.set(series.id, series as unknown as PrometheusAlertTestSeriesInput);
    }
    const evaluations = item.evaluations.map((evaluation) => {
      if (
        !record(evaluation) ||
        !safeMs(evaluation.offsetMs) ||
        !Array.isArray(evaluation.requiredSeries)
      )
        return invalid();
      totalAssociations += evaluation.requiredSeries.length;
      if (totalAssociations > MAX_DIAGNOSTICS) return invalid();
      const linked = new Set<string>();
      for (const id of evaluation.requiredSeries) {
        if (!safeText(id) || linked.has(id)) return invalid();
        linked.add(id);
      }
      return { offsetMs: evaluation.offsetMs as number, requiredSeries: [...linked].sort(compare) };
    });
    return {
      id: item.id as string,
      file: item.source.file as string,
      line: item.source.line as number,
      startMs: item.startMs as number,
      sampleIntervalMs: item.sampleIntervalMs as number,
      seriesById,
      evaluations,
    };
  });

  const results = cases.map((item) => ({
    id: item.id,
    source: { file: item.file, line: item.line },
    evaluations: item.evaluations.map((evaluation) => {
      const beyondHorizon: string[] = [];
      const incompleteSeries: string[] = [];
      const absentSeries: string[] = [];
      const missingAssociations: string[] = [];
      const evaluationTime = BigInt(item.startMs) + BigInt(evaluation.offsetMs);
      for (const id of evaluation.requiredSeries) {
        const series = item.seriesById.get(id);
        if (!series) {
          missingAssociations.push(id);
        } else if (series.availability === 'incomplete') {
          incompleteSeries.push(id);
        } else if (series.availability === 'absent') {
          absentSeries.push(id);
        } else {
          const lastSample =
            BigInt(item.startMs) +
            (BigInt(series.sampleCount!) - 1n) * BigInt(item.sampleIntervalMs);
          if (evaluationTime > lastSample) beyondHorizon.push(id);
        }
      }
      return {
        offsetMs: evaluation.offsetMs,
        beyondHorizon,
        incompleteSeries,
        absentSeries,
        missingAssociations,
      };
    }),
  }));
  results.sort((a, b) => compare(a.id, b.id));
  for (const result of results)
    result.evaluations.sort(
      (a, b) =>
        a.offsetMs - b.offsetMs ||
        compare(
          JSON.stringify([
            a.beyondHorizon,
            a.incompleteSeries,
            a.absentSeries,
            a.missingAssociations,
          ]),
          JSON.stringify([
            b.beyondHorizon,
            b.incompleteSeries,
            b.absentSeries,
            b.missingAssociations,
          ]),
        ),
    );
  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_DURATION_VERSION,
    evidenceCeiling: 'static_tool' as const,
    cases: results,
  };
}
