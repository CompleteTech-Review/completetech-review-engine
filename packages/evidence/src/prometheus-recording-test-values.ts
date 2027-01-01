/** Compares explicit numeric samples in normalized promtool recording-rule tests. */
export const PROMETHEUS_RECORDING_TEST_VALUES_VERSION = '1.0.0';

const MAX_CASES = 10_000;
const MAX_SAMPLES = 50_000;
const MAX_LABELS = 100;
const MAX_TEXT = 2_048;

export interface PrometheusRecordingTestLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusRecordingTestSample {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

export interface PrometheusRecordingTestCase {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly group: string;
  readonly evalTime: string;
  readonly expression: string;
  readonly samples: readonly {
    readonly labels: Readonly<Record<string, string>>;
    readonly value: unknown;
  }[];
}

export type PrometheusRecordingTestSnapshot =
  | { readonly status: 'complete'; readonly cases: readonly PrometheusRecordingTestCase[] }
  | { readonly status: 'incomplete' };

export interface PrometheusRecordingTestValueDiagnostic {
  readonly kind: 'series_removed' | 'value_changed';
  readonly group: string;
  readonly evalTime: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly beforeValue: number;
  readonly afterValue?: number;
  readonly beforeLocation: PrometheusRecordingTestLocation;
  readonly afterLocation?: PrometheusRecordingTestLocation;
  readonly evidenceLevel: 'static_tool';
}

export interface PrometheusRecordingTestInconclusive {
  readonly reason:
    'test_removed' | 'unsupported_expression' | 'sample_kind_unsupported' | 'metric_changed';
  readonly group: string;
  readonly evalTime: string;
  readonly location: PrometheusRecordingTestLocation;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized Prometheus recording test values');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
}

function path(value: unknown): value is string {
  return (
    text(value) &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function metricReference(expression: string): string | undefined {
  const match =
    /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{(?:[A-Za-z_][A-Za-z0-9_]*\s*=\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*"(?:[^"\\]|\\.)*")*)?\})?$/.exec(
      expression.trim(),
    );
  return match?.[1];
}

function normalizeLabels(value: unknown): Readonly<Record<string, string>> {
  if (!record(value) || Object.keys(value).length > MAX_LABELS) return invalid();
  const normalized: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of Object.keys(value).sort(compare)) {
    const label = value[key];
    if (
      !/^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(key) ||
      typeof label !== 'string' ||
      label.length > MAX_TEXT
    )
      return invalid();
    normalized[key] = label;
  }
  return normalized;
}

interface NormalizedSample {
  readonly labels: Readonly<Record<string, string>>;
  readonly labelsKey: string;
  readonly value?: number;
}
interface NormalizedCase {
  readonly id: string;
  readonly group: string;
  readonly evalTime: string;
  readonly metric: string | undefined;
  readonly location: PrometheusRecordingTestLocation;
  readonly samples: readonly NormalizedSample[];
  readonly unsupportedSample: boolean;
}

function normalizeSnapshot(value: unknown): 'incomplete' | readonly NormalizedCase[] {
  if (!record(value)) return invalid();
  if (value.status === 'incomplete') {
    if (Object.keys(value).some((key) => key !== 'status')) return invalid();
    return 'incomplete';
  }
  if (value.status !== 'complete' || !Array.isArray(value.cases) || value.cases.length > MAX_CASES)
    return invalid();
  const ids = new Set<string>();
  let totalSamples = 0;
  const cases: NormalizedCase[] = [];
  for (const candidate of value.cases) {
    if (
      !record(candidate) ||
      !text(candidate.id) ||
      !path(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1 ||
      !text(candidate.group) ||
      !text(candidate.evalTime) ||
      !text(candidate.expression) ||
      !Array.isArray(candidate.samples)
    )
      return invalid();
    if (ids.has(candidate.id)) return invalid();
    ids.add(candidate.id);
    totalSamples += candidate.samples.length;
    if (totalSamples > MAX_SAMPLES) return invalid();
    const sampleIds = new Set<string>();
    let unsupportedSample = false;
    const samples: NormalizedSample[] = [];
    for (const sample of candidate.samples) {
      if (!record(sample)) return invalid();
      const labels = normalizeLabels(sample.labels);
      const keys = Object.keys(labels).sort(compare);
      const labelsKey = JSON.stringify(keys.map((key) => [key, labels[key]]));
      if (sampleIds.has(labelsKey)) return invalid();
      sampleIds.add(labelsKey);
      if (typeof sample.value === 'number' && !Number.isFinite(sample.value)) return invalid();
      const numeric = typeof sample.value === 'number';
      if (!numeric) unsupportedSample = true;
      samples.push({ labels, labelsKey, ...(numeric ? { value: sample.value as number } : {}) });
    }
    cases.push({
      id: candidate.id,
      group: candidate.group,
      evalTime: candidate.evalTime,
      metric: metricReference(candidate.expression),
      location: { file: candidate.file, line: candidate.line as number },
      samples,
      unsupportedSample,
    });
  }
  return cases;
}

function caseKey(item: NormalizedCase): string {
  return JSON.stringify([item.id, item.group, item.evalTime]);
}

/** Reports lost or changed expected series for exact direct metric references only. */
export function comparePrometheusRecordingTestValues(input: {
  readonly before: PrometheusRecordingTestSnapshot;
  readonly after: PrometheusRecordingTestSnapshot;
}) {
  if (!record(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (before === 'incomplete' || after === 'incomplete')
    return {
      validatorVersion: PROMETHEUS_RECORDING_TEST_VALUES_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'incomplete' as const,
      unavailable: [
        ...(before === 'incomplete' ? ['before' as const] : []),
        ...(after === 'incomplete' ? ['after' as const] : []),
      ],
      diagnostics: [] as const,
      inconclusive: [] as const,
    };

  const afterByKey = new Map(after.map((item) => [caseKey(item), item]));
  const diagnostics: PrometheusRecordingTestValueDiagnostic[] = [];
  const inconclusive: PrometheusRecordingTestInconclusive[] = [];
  for (const item of before) {
    const matching = afterByKey.get(caseKey(item));
    if (!matching) {
      inconclusive.push({
        reason: 'test_removed',
        group: item.group,
        evalTime: item.evalTime,
        location: item.location,
      });
      continue;
    }
    if (!item.metric || !matching.metric) {
      inconclusive.push({
        reason: 'unsupported_expression',
        group: item.group,
        evalTime: item.evalTime,
        location: item.location,
      });
      continue;
    }
    if (item.metric !== matching.metric) {
      inconclusive.push({
        reason: 'metric_changed',
        group: item.group,
        evalTime: item.evalTime,
        location: item.location,
      });
      continue;
    }
    if (item.unsupportedSample || matching.unsupportedSample) {
      inconclusive.push({
        reason: 'sample_kind_unsupported',
        group: item.group,
        evalTime: item.evalTime,
        location: item.location,
      });
      continue;
    }
    const current = new Map(matching.samples.map((sample) => [sample.labelsKey, sample]));
    for (const sample of item.samples) {
      const replacement = current.get(sample.labelsKey);
      if (!replacement) {
        diagnostics.push({
          kind: 'series_removed',
          group: item.group,
          evalTime: item.evalTime,
          metric: item.metric,
          labels: sample.labels,
          beforeValue: sample.value!,
          beforeLocation: item.location,
          afterLocation: matching.location,
          evidenceLevel: 'static_tool',
        });
      } else if (replacement.value !== sample.value) {
        diagnostics.push({
          kind: 'value_changed',
          group: item.group,
          evalTime: item.evalTime,
          metric: item.metric,
          labels: sample.labels,
          beforeValue: sample.value!,
          afterValue: replacement.value!,
          beforeLocation: item.location,
          afterLocation: matching.location,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.group, b.group) ||
      compare(a.evalTime, b.evalTime) ||
      compare(a.metric, b.metric) ||
      compare(JSON.stringify(a.labels), JSON.stringify(b.labels)) ||
      compare(a.kind, b.kind),
  );
  inconclusive.sort(
    (a, b) =>
      compare(a.group, b.group) || compare(a.evalTime, b.evalTime) || compare(a.reason, b.reason),
  );
  return {
    validatorVersion: PROMETHEUS_RECORDING_TEST_VALUES_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status: 'compared' as const,
    diagnostics,
    inconclusive,
  };
}
