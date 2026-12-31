/** Compares normalized promtool alert test expectations for removed annotation checks without running promtool. */
export const PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION = '1.0.0';

const MAX_EXPECTATIONS = 20_000;
const MAX_LABELS = 100;
const MAX_ANNOTATIONS = 100;
const MAX_DIAGNOSTICS = 20_000;
const MAX_TEXT = 1_024;

export interface PrometheusAlertTestSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface PrometheusAlertTestAnnotation {
  readonly value: string;
  readonly location: PrometheusAlertTestSourceLocation;
}

export interface PrometheusAlertTestExpectation {
  readonly suite: string;
  readonly group: string;
  readonly evalTime: string;
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, PrometheusAlertTestAnnotation>>;
}

export type PrometheusAlertTestExpectations =
  | {
      readonly status: 'complete';
      readonly revision: string;
      readonly expectations: readonly PrometheusAlertTestExpectation[];
    }
  | { readonly status: 'unavailable' };

export interface RemovedAnnotationExpectationDiagnostic {
  readonly code: 'removed_expected_annotation';
  readonly suite: string;
  readonly group: string;
  readonly evalTime: string;
  readonly alert: string;
  readonly labelKeys: readonly string[];
  readonly annotationKey: string;
  readonly beforeLocation: PrometheusAlertTestSourceLocation;
}

export type PrometheusAlertTestAnnotationsResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly diagnostics: readonly RemovedAnnotationExpectationDiagnostic[];
      readonly truncated: boolean;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'unavailable';
      readonly reason: 'incomplete_input';
      readonly diagnostics: readonly [];
      readonly truncated: false;
    };

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid promtool alert test annotations input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function safeText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
}

function safePath(value: unknown): value is string {
  return (
    safeText(value) &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeLocation(value: unknown): PrometheusAlertTestSourceLocation {
  if (
    !record(value) ||
    !safePath(value.file) ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1 ||
    !Number.isSafeInteger(value.column) ||
    (value.column as number) < 1
  ) {
    return invalid();
  }
  return {
    file: value.file,
    line: value.line as number,
    column: value.column as number,
  };
}

function normalizeLabels(value: unknown): Readonly<Record<string, string>> {
  if (!record(value) || Object.keys(value).length > MAX_LABELS) return invalid();
  const labels: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, label] of Object.entries(value)) {
    if (!safeText(key) || typeof label !== 'string' || label.length > MAX_TEXT) return invalid();
    labels[key] = label;
  }
  return labels;
}

function normalizeAnnotations(
  value: unknown,
): Readonly<Record<string, PrometheusAlertTestAnnotation>> {
  if (!record(value) || Object.keys(value).length > MAX_ANNOTATIONS) return invalid();
  const annotations: Record<string, PrometheusAlertTestAnnotation> = Object.create(null) as Record<
    string,
    PrometheusAlertTestAnnotation
  >;
  for (const [key, candidate] of Object.entries(value)) {
    if (
      !safeText(key) ||
      !record(candidate) ||
      typeof candidate.value !== 'string' ||
      candidate.value.length > MAX_TEXT
    ) {
      return invalid();
    }
    annotations[key] = {
      value: candidate.value,
      location: normalizeLocation(candidate.location),
    };
  }
  return annotations;
}

interface NormalizedSideComplete {
  readonly status: 'complete';
  readonly map: ReadonlyMap<string, PrometheusAlertTestExpectation>;
}

type NormalizedSide = NormalizedSideComplete | { readonly status: 'unavailable' };

function expectationIdentity(
  suite: string,
  group: string,
  evalTime: string,
  alert: string,
  labels: Readonly<Record<string, string>>,
): string {
  const sortedEntries = Object.keys(labels)
    .sort(compare)
    .map((key) => [key, labels[key]]);
  return JSON.stringify([suite, group, evalTime, alert, sortedEntries]);
}

function normalizeSide(value: unknown): NormalizedSide {
  if (!record(value)) return invalid();
  if (value.status === 'unavailable') {
    if (Object.keys(value).some((key) => key !== 'status')) return invalid();
    return { status: 'unavailable' };
  }
  if (
    value.status !== 'complete' ||
    !safeText(value.revision) ||
    !Array.isArray(value.expectations) ||
    value.expectations.length > MAX_EXPECTATIONS
  ) {
    return invalid();
  }

  const map = new Map<string, PrometheusAlertTestExpectation>();
  for (const candidate of value.expectations) {
    if (
      !record(candidate) ||
      !safeText(candidate.suite) ||
      !safeText(candidate.group) ||
      !safeText(candidate.evalTime) ||
      !safeText(candidate.alert)
    ) {
      return invalid();
    }
    const labels = normalizeLabels(candidate.labels);
    const annotations = normalizeAnnotations(candidate.annotations);
    const key = expectationIdentity(
      candidate.suite,
      candidate.group,
      candidate.evalTime,
      candidate.alert,
      labels,
    );
    if (map.has(key)) return invalid();
    map.set(key, {
      suite: candidate.suite,
      group: candidate.group,
      evalTime: candidate.evalTime,
      alert: candidate.alert,
      labels,
      annotations,
    });
  }
  return { status: 'complete', map };
}

function compareDiagnostics(
  a: RemovedAnnotationExpectationDiagnostic,
  b: RemovedAnnotationExpectationDiagnostic,
): number {
  return (
    compare(a.suite, b.suite) ||
    compare(a.group, b.group) ||
    compare(a.evalTime, b.evalTime) ||
    compare(a.alert, b.alert) ||
    compare(a.annotationKey, b.annotationKey) ||
    compare(a.beforeLocation.file, b.beforeLocation.file) ||
    a.beforeLocation.line - b.beforeLocation.line ||
    a.beforeLocation.column - b.beforeLocation.column ||
    compare(a.labelKeys.join('\0'), b.labelKeys.join('\0'))
  );
}

/** Reports expected annotation keys removed from retained promtool alert test expectations, capped at static_tool. */
export function comparePrometheusAlertTestAnnotations(input: {
  readonly before: PrometheusAlertTestExpectations;
  readonly after: PrometheusAlertTestExpectations;
}): PrometheusAlertTestAnnotationsResult {
  if (!record(input)) return invalid();
  const before = normalizeSide(input.before);
  const after = normalizeSide(input.after);
  if (before.status === 'unavailable' || after.status === 'unavailable') {
    return {
      validatorVersion: PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'unavailable',
      reason: 'incomplete_input',
      diagnostics: [],
      truncated: false,
    };
  }

  const diagnostics: RemovedAnnotationExpectationDiagnostic[] = [];
  for (const [key, beforeItem] of before.map) {
    const afterItem = after.map.get(key);
    if (!afterItem) continue;
    const labelKeys = Object.keys(beforeItem.labels).sort(compare);
    for (const annotationKey of Object.keys(beforeItem.annotations)) {
      if (Object.hasOwn(afterItem.annotations, annotationKey)) continue;
      diagnostics.push({
        code: 'removed_expected_annotation',
        suite: beforeItem.suite,
        group: beforeItem.group,
        evalTime: beforeItem.evalTime,
        alert: beforeItem.alert,
        labelKeys,
        annotationKey,
        beforeLocation: beforeItem.annotations[annotationKey]!.location,
      });
    }
  }

  diagnostics.sort(compareDiagnostics);
  const truncated = diagnostics.length > MAX_DIAGNOSTICS;
  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_ANNOTATIONS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    diagnostics: truncated ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics,
    truncated,
  };
}
