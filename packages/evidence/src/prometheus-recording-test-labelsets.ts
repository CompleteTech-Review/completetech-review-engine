/** Offline comparison of caller-normalized promtool recording-rule expectations. */
export const PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION = '1.0.0';

const CASE_LIMIT = 2_000;
const SAMPLE_LIMIT = 20_000;
const TEXT_LIMIT = 1_024;

export interface PrometheusRecordingTestCase {
  readonly testId: string;
  readonly evaluationTime: string;
  readonly recordingRule: string;
  readonly samples: readonly PrometheusRecordingTestSample[];
}

export interface PrometheusRecordingTestSample {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

export type PrometheusRecordingTestInventory =
  | { readonly status: 'complete'; readonly cases: readonly PrometheusRecordingTestCase[] }
  | { readonly status: 'partial' };

export interface PrometheusRecordingTestLabelsetLoss {
  readonly testId: string;
  readonly evaluationTime: string;
  readonly recordingRule: string;
  readonly labelKeys: readonly string[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const boundedText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= TEXT_LIMIT;

function normalize(inventory: unknown): Map<string, PrometheusRecordingTestCase> | undefined {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) return invalid();
  const input = inventory as Record<string, unknown>;
  if (input.status === 'partial') return undefined;
  if (input.status !== 'complete' || !Array.isArray(input.cases) || input.cases.length > CASE_LIMIT)
    return invalid();

  const cases = new Map<string, PrometheusRecordingTestCase>();
  let totalSamples = 0;
  for (const item of input.cases) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid();
    const testCase = item as Record<string, unknown>;
    if (
      !boundedText(testCase.testId) ||
      !boundedText(testCase.evaluationTime) ||
      !boundedText(testCase.recordingRule) ||
      !Array.isArray(testCase.samples)
    )
      return invalid();
    const identity = JSON.stringify([
      testCase.testId,
      testCase.evaluationTime,
      testCase.recordingRule,
    ]);
    if (cases.has(identity)) return invalid();
    const samples: PrometheusRecordingTestSample[] = [];
    for (const sample of testCase.samples) {
      if (
        ++totalSamples > SAMPLE_LIMIT ||
        !sample ||
        typeof sample !== 'object' ||
        Array.isArray(sample)
      )
        return invalid();
      const candidate = sample as Record<string, unknown>;
      if (
        !candidate.labels ||
        typeof candidate.labels !== 'object' ||
        Array.isArray(candidate.labels) ||
        typeof candidate.value !== 'number' ||
        !Number.isFinite(candidate.value)
      )
        return invalid();
      const labels = candidate.labels as Record<string, unknown>;
      const normalized: Record<string, string> = {};
      for (const key of Object.keys(labels).sort(compareText)) {
        if (!boundedText(key) || typeof labels[key] !== 'string' || labels[key].length > TEXT_LIMIT)
          return invalid();
        Object.defineProperty(normalized, key, {
          value: labels[key],
          enumerable: true,
          writable: false,
        });
      }
      samples.push({ labels: normalized, value: candidate.value });
    }
    cases.set(identity, {
      testId: testCase.testId,
      evaluationTime: testCase.evaluationTime,
      recordingRule: testCase.recordingRule,
      samples,
    });
  }
  return cases;
}

/** Compares exact output label sets; it does not evaluate PromQL or invoke promtool. */
export function comparePrometheusRecordingTestLabelsets(input: {
  readonly before: PrometheusRecordingTestInventory;
  readonly after: PrometheusRecordingTestInventory;
}): {
  readonly validatorVersion: typeof PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'compared' | 'incomplete';
  readonly losses: readonly PrometheusRecordingTestLabelsetLoss[];
} {
  if (!input || typeof input !== 'object') return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (!before || !after)
    return {
      validatorVersion: PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      losses: [],
    };

  const losses: PrometheusRecordingTestLabelsetLoss[] = [];
  for (const [identity, oldCase] of before) {
    const newCase = after.get(identity);
    if (!newCase) continue;
    const newLabelsets = new Set(newCase.samples.map((sample) => JSON.stringify(sample.labels)));
    const newValues = new Set(newCase.samples.map((sample) => sample.value));
    const lost = new Map<string, readonly string[]>();
    for (const sample of oldCase.samples) {
      const labelset = JSON.stringify(sample.labels);
      // Duplicated expectations are one label set; a value-only change is retained.
      if (!newLabelsets.has(labelset) && newValues.has(sample.value)) {
        lost.set(labelset, Object.keys(sample.labels).sort(compareText));
      }
    }
    for (const labelKeys of lost.values())
      losses.push({
        testId: oldCase.testId,
        evaluationTime: oldCase.evaluationTime,
        recordingRule: oldCase.recordingRule,
        labelKeys,
      });
  }
  losses.sort(
    (a, b) =>
      compareText(a.testId, b.testId) ||
      compareText(a.evaluationTime, b.evaluationTime) ||
      compareText(a.recordingRule, b.recordingRule) ||
      compareText(JSON.stringify(a.labelKeys), JSON.stringify(b.labelKeys)),
  );
  return {
    validatorVersion: PROMETHEUS_RECORDING_TEST_LABELSETS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    losses,
  };
}
