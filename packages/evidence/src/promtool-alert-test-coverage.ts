/** Projects caller-decoded promtool observations onto changed alert rules without running promtool. */
export const PROMTOOL_ALERT_TEST_COVERAGE_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_FILES = 5_000;
const MAX_CASES = 20_000;
const MAX_LABELS = 100;
const MAX_TEXT = 1_024;

export interface ChangedPrometheusAlert {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
}

export type ChangedPrometheusAlerts =
  | {
      readonly status: 'complete';
      readonly revision: string;
      readonly rules: readonly ChangedPrometheusAlert[];
    }
  | { readonly status: 'unavailable' };

export interface PromtoolAlertTestObservation {
  readonly id: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly outcome: 'passed' | 'failed';
  readonly expectation: 'firing' | 'no_alert';
  readonly expectedLabels?: Readonly<Record<string, string>>;
}

export type PromtoolAlertTestObservations =
  | {
      readonly status: 'available';
      readonly revision: string;
      readonly ruleFiles: readonly string[];
      readonly cases: readonly PromtoolAlertTestObservation[];
    }
  | { readonly status: 'unavailable' };

export interface PromtoolAlertTestCoverage {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly passingFiring: readonly string[];
  readonly passingNoAlert: readonly string[];
  readonly failed: readonly string[];
  readonly labelMismatches: readonly string[];
  readonly status:
    'covered' | 'negative_only' | 'failed' | 'label_mismatch' | 'missing' | 'unavailable';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid promtool alert test coverage input');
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

function normalizeLabels(
  value: unknown,
  optional = false,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined && optional) return undefined;
  if (!record(value) || Object.keys(value).length > MAX_LABELS) return invalid();
  const labels: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, label] of Object.entries(value)) {
    if (!safeText(key) || typeof label !== 'string' || label.length > MAX_TEXT) return invalid();
    labels[key] = label;
  }
  return labels;
}

function sameLabels(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>> | undefined,
) {
  if (!b) return false;
  const ak = Object.keys(a).sort(compare);
  const bk = Object.keys(b).sort(compare);
  return (
    ak.length === bk.length && ak.every((key, index) => key === bk[index] && a[key] === b[key])
  );
}

/** Reports attributable test observations for each changed alert, capped at static_tool. */
export function comparePromtoolAlertTestCoverage(input: {
  readonly changed: ChangedPrometheusAlerts;
  readonly observations: PromtoolAlertTestObservations;
}) {
  if (!record(input) || !record(input.changed) || !record(input.observations)) return invalid();
  const { changed, observations } = input;
  if (changed.status === 'unavailable') {
    if (Object.keys(changed).some((key) => key !== 'status')) return invalid();
    return {
      validatorVersion: PROMTOOL_ALERT_TEST_COVERAGE_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'unavailable' as const,
      alerts: [] as const,
    };
  }
  if (
    changed.status !== 'complete' ||
    !safeText(changed.revision) ||
    !Array.isArray(changed.rules) ||
    changed.rules.length > MAX_RULES
  )
    return invalid();

  const rules: ChangedPrometheusAlert[] = [];
  const identities = new Set<string>();
  for (const candidate of changed.rules) {
    if (
      !record(candidate) ||
      !safePath(candidate.file) ||
      !safeText(candidate.group) ||
      !safeText(candidate.alert)
    )
      return invalid();
    const labels = normalizeLabels(candidate.labels);
    const key = JSON.stringify([candidate.file, candidate.group, candidate.alert]);
    if (identities.has(key)) return invalid();
    identities.add(key);
    rules.push({
      file: candidate.file,
      group: candidate.group,
      alert: candidate.alert,
      labels: labels!,
    });
  }

  if (observations.status === 'unavailable') {
    if (Object.keys(observations).some((key) => key !== 'status')) return invalid();
    return {
      validatorVersion: PROMTOOL_ALERT_TEST_COVERAGE_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'unavailable' as const,
      alerts: rules.map((rule) => ({
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
        passingFiring: [],
        passingNoAlert: [],
        failed: [],
        labelMismatches: [],
        status: 'unavailable' as const,
      })),
    };
  }
  if (
    observations.status !== 'available' ||
    !safeText(observations.revision) ||
    !Array.isArray(observations.ruleFiles) ||
    observations.ruleFiles.length > MAX_FILES ||
    !Array.isArray(observations.cases) ||
    observations.cases.length > MAX_CASES
  )
    return invalid();

  const files = new Set<string>();
  for (const file of observations.ruleFiles) {
    if (!safePath(file) || files.has(file)) return invalid();
    files.add(file);
  }
  const caseIds = new Set<string>();
  const cases: PromtoolAlertTestObservation[] = [];
  for (const candidate of observations.cases) {
    if (
      !record(candidate) ||
      !safeText(candidate.id) ||
      !safePath(candidate.file) ||
      !safeText(candidate.group) ||
      !safeText(candidate.alert) ||
      (candidate.outcome !== 'passed' && candidate.outcome !== 'failed') ||
      (candidate.expectation !== 'firing' && candidate.expectation !== 'no_alert')
    )
      return invalid();
    if (caseIds.has(candidate.id)) return invalid();
    caseIds.add(candidate.id);
    const expectedLabels = normalizeLabels(candidate.expectedLabels, true);
    if (candidate.expectation === 'firing' && !expectedLabels) return invalid();
    if (candidate.expectation === 'no_alert' && expectedLabels !== undefined) return invalid();
    cases.push({
      id: candidate.id,
      file: candidate.file,
      group: candidate.group,
      alert: candidate.alert,
      outcome: candidate.outcome,
      expectation: candidate.expectation,
      ...(expectedLabels ? { expectedLabels } : {}),
    });
  }

  const matchingSnapshot = observations.revision === changed.revision;
  const alerts = rules.map((rule) => {
    const unavailable = !matchingSnapshot || !files.has(rule.file);
    const attributed = unavailable
      ? []
      : cases.filter(
          (item) =>
            item.file === rule.file && item.group === rule.group && item.alert === rule.alert,
        );
    const passingFiring: string[] = [];
    const passingNoAlert: string[] = [];
    const failed: string[] = [];
    const labelMismatches: string[] = [];
    for (const item of attributed) {
      if (item.outcome === 'failed') {
        failed.push(item.id);
      } else if (item.expectation === 'firing' && !sameLabels(rule.labels, item.expectedLabels)) {
        labelMismatches.push(item.id);
      } else if (item.expectation === 'firing') {
        passingFiring.push(item.id);
      } else {
        passingNoAlert.push(item.id);
      }
    }
    for (const list of [passingFiring, passingNoAlert, failed, labelMismatches]) list.sort(compare);
    const status = unavailable
      ? 'unavailable'
      : passingFiring.length
        ? 'covered'
        : passingNoAlert.length
          ? 'negative_only'
          : failed.length
            ? 'failed'
            : labelMismatches.length
              ? 'label_mismatch'
              : 'missing';
    return {
      file: rule.file,
      group: rule.group,
      alert: rule.alert,
      passingFiring,
      passingNoAlert,
      failed,
      labelMismatches,
      status,
    };
  });
  return {
    validatorVersion: PROMTOOL_ALERT_TEST_COVERAGE_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status: 'compared' as const,
    alerts,
  };
}
