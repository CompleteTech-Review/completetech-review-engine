/** Compares caller-normalized alert test expectations; templates and PromQL are not evaluated. */
export const PROMETHEUS_ALERT_TEST_VALUES_VERSION = '1.0.0';

const CASE_LIMIT = 5_000;
const ALERT_LIMIT = 20_000;
const ANNOTATION_LIMIT = 100;

export interface PrometheusAlertTestAlert {
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
  /** Annotation names whose parsed rule templates explicitly reference the numeric sample value. */
  readonly sampleValueAnnotations: readonly string[];
  /** Annotation names whose template parsing could not determine sample-value use. */
  readonly ambiguousAnnotations: readonly string[];
  /** Values independently supplied by the normalized promtool test case. */
  readonly expectedAnnotations: Readonly<Record<string, string>>;
}

export interface PrometheusAlertTestCase {
  readonly id: string;
  readonly evaluationTime: string;
  readonly alerts: readonly PrometheusAlertTestAlert[];
}

export type PrometheusAlertTestInventory =
  | { readonly status: 'complete'; readonly cases: readonly PrometheusAlertTestCase[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export type PrometheusAlertTestValueDiagnostic =
  | {
      readonly code: 'missing-sample-value-expectation';
      readonly testId: string;
      readonly evaluationTime: string;
      readonly alert: string;
      readonly labels: Readonly<Record<string, string>>;
      readonly annotation: string;
      readonly otherExpectedAnnotations: readonly string[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-sample-value-reference';
      readonly testId: string;
      readonly evaluationTime: string;
      readonly alert: string;
      readonly labels: Readonly<Record<string, string>>;
      readonly annotation: string;
      readonly evidenceLevel: 'static_tool';
    };

export type PrometheusAlertTestValuesResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_VALUES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly diagnostics: readonly PrometheusAlertTestValueDiagnostic[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_VALUES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly diagnostics: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validName = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 && /^[A-Za-z0-9_:@.-]+$/.test(v);
const validTextMap = (
  v: unknown,
  keyValidator: (key: string) => boolean,
): v is Record<string, string> => {
  if (!record(v) || Object.keys(v).length > ANNOTATION_LIMIT) return false;
  return Object.entries(v).every(
    ([key, value]) => keyValidator(key) && typeof value === 'string' && value.length <= 4096,
  );
};
const labelName = (v: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(v) && v.length <= 256;
const annotationName = (v: string): boolean => validName(v);

function normalizeInventory(value: unknown): PrometheusAlertTestInventory {
  if (!record(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.cases) || value.cases.length > CASE_LIMIT)
    return invalid();
  let alertCount = 0;
  const caseKeys = new Set<string>();
  for (const item of value.cases) {
    if (
      !record(item) ||
      !validName(item.id) ||
      typeof item.evaluationTime !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(item.evaluationTime) ||
      !Number.isFinite(Date.parse(item.evaluationTime)) ||
      !Array.isArray(item.alerts)
    )
      return invalid();
    const caseKey = JSON.stringify([item.id, item.evaluationTime]);
    if (caseKeys.has(caseKey)) return invalid();
    caseKeys.add(caseKey);
    alertCount += item.alerts.length;
    if (alertCount > ALERT_LIMIT) return invalid();
    const alertKeys = new Set<string>();
    for (const alert of item.alerts) {
      if (
        !record(alert) ||
        !validName(alert.alert) ||
        !validTextMap(alert.labels, labelName) ||
        !Array.isArray(alert.sampleValueAnnotations) ||
        !Array.isArray(alert.ambiguousAnnotations) ||
        !validTextMap(alert.expectedAnnotations, annotationName) ||
        alert.sampleValueAnnotations.length > ANNOTATION_LIMIT ||
        alert.ambiguousAnnotations.length > ANNOTATION_LIMIT
      )
        return invalid();
      const refs = [...alert.sampleValueAnnotations, ...alert.ambiguousAnnotations];
      if (!refs.every(annotationName) || new Set(refs).size !== refs.length) return invalid();
      const alertKey = JSON.stringify([alert.alert, sortedEntries(alert.labels)]);
      if (alertKeys.has(alertKey)) return invalid();
      alertKeys.add(alertKey);
    }
  }
  return value as unknown as PrometheusAlertTestInventory;
}

function sortedEntries(
  value: Readonly<Record<string, string>>,
): readonly (readonly [string, string])[] {
  return Object.entries(value).sort(([a], [b]) => cmp(a, b));
}

function alertKey(alert: PrometheusAlertTestAlert): string {
  return JSON.stringify([alert.alert, sortedEntries(alert.labels)]);
}

function diagnosticKey(item: PrometheusAlertTestValueDiagnostic): string {
  return JSON.stringify([
    item.testId,
    item.evaluationTime,
    item.alert,
    sortedEntries(item.labels),
    item.annotation,
    item.code,
  ]);
}

/** Reports only dropped expectations that were previously supplied for explicitly parsed value references. */
export function comparePrometheusAlertTestValues(input: {
  readonly base: PrometheusAlertTestInventory;
  readonly head: PrometheusAlertTestInventory;
}): PrometheusAlertTestValuesResult {
  if (!record(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_TEST_VALUES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      diagnostics: [],
    };
  }

  const headCases = new Map(
    head.cases.map((item) => [JSON.stringify([item.id, item.evaluationTime]), item]),
  );
  const diagnostics: PrometheusAlertTestValueDiagnostic[] = [];
  for (const beforeCase of base.cases) {
    const afterCase = headCases.get(JSON.stringify([beforeCase.id, beforeCase.evaluationTime]));
    if (!afterCase) continue;
    const afterAlerts = new Map(afterCase.alerts.map((item) => [alertKey(item), item]));
    for (const beforeAlert of beforeCase.alerts) {
      const afterAlert = afterAlerts.get(alertKey(beforeAlert));
      if (!afterAlert) continue;
      for (const annotation of beforeAlert.sampleValueAnnotations) {
        if (!(annotation in beforeAlert.expectedAnnotations)) continue;
        if (afterAlert.ambiguousAnnotations.includes(annotation)) {
          diagnostics.push({
            code: 'ambiguous-sample-value-reference',
            testId: beforeCase.id,
            evaluationTime: beforeCase.evaluationTime,
            alert: beforeAlert.alert,
            labels: Object.fromEntries(sortedEntries(beforeAlert.labels)),
            annotation,
            evidenceLevel: 'static_tool',
          });
        } else if (!(annotation in afterAlert.expectedAnnotations)) {
          diagnostics.push({
            code: 'missing-sample-value-expectation',
            testId: beforeCase.id,
            evaluationTime: beforeCase.evaluationTime,
            alert: beforeAlert.alert,
            labels: Object.fromEntries(sortedEntries(beforeAlert.labels)),
            annotation,
            otherExpectedAnnotations: Object.keys(afterAlert.expectedAnnotations).sort(cmp),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  diagnostics.sort((a, b) => cmp(diagnosticKey(a), diagnosticKey(b)));
  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_VALUES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    diagnostics,
  };
}
