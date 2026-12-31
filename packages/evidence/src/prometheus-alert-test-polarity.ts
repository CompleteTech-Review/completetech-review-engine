import {
  comparePromtoolAlertTestCoverage,
  type ChangedPrometheusAlerts,
  type PromtoolAlertTestObservations,
} from './promtool-alert-test-coverage.js';

export const PROMETHEUS_ALERT_TEST_POLARITY_VERSION = '1.0.0';

export interface PrometheusAlertNegativeCoverageChange {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly removedPassingNoAlert: readonly string[];
  readonly remainingPassingNoAlert: readonly string[];
  readonly retainedFailed: readonly string[];
  readonly status: 'lost' | 'retained' | 'unavailable';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sameLabels = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => {
  const ak = Object.keys(a).sort(compare);
  const bk = Object.keys(b).sort(compare);
  return (
    ak.length === bk.length && ak.every((key, index) => key === bk[index] && a[key] === b[key])
  );
};

/** Compares two independently projected revisions; it does not run promtool. */
export function comparePrometheusAlertTestPolarity(input: {
  readonly before: {
    readonly changed: ChangedPrometheusAlerts;
    readonly observations: PromtoolAlertTestObservations;
  };
  readonly after: {
    readonly changed: ChangedPrometheusAlerts;
    readonly observations: PromtoolAlertTestObservations;
  };
}) {
  const before = comparePromtoolAlertTestCoverage(input.before);
  const after = comparePromtoolAlertTestCoverage(input.after);
  const beforeRules = input.before.changed.status === 'complete' ? input.before.changed.rules : [];
  const afterRules = input.after.changed.status === 'complete' ? input.after.changed.rules : [];
  const alerts: PrometheusAlertNegativeCoverageChange[] = [];

  for (const rule of beforeRules) {
    const prior = before.alerts.find(
      (item) => item.file === rule.file && item.group === rule.group && item.alert === rule.alert,
    );
    if (!prior?.passingNoAlert.length) continue;
    const currentRule = afterRules.find(
      (candidate) =>
        candidate.file === rule.file &&
        candidate.group === rule.group &&
        candidate.alert === rule.alert,
    );
    const current = after.alerts.find(
      (item) => item.file === rule.file && item.group === rule.group && item.alert === rule.alert,
    );
    const available =
      !!currentRule &&
      sameLabels(rule.labels, currentRule.labels) &&
      !!current &&
      current.status !== 'unavailable';
    const remaining: readonly string[] =
      currentRule &&
      current &&
      sameLabels(rule.labels, currentRule.labels) &&
      current.status !== 'unavailable'
        ? current.passingNoAlert
        : [];
    const failed: readonly string[] =
      currentRule &&
      current &&
      sameLabels(rule.labels, currentRule.labels) &&
      current.status !== 'unavailable'
        ? current.failed
        : [];
    const priorIds: readonly string[] = prior.passingNoAlert;
    const remainingSet = new Set(remaining);
    alerts.push({
      file: rule.file,
      group: rule.group,
      alert: rule.alert,
      labels: rule.labels,
      removedPassingNoAlert: available ? priorIds.filter((id) => !remainingSet.has(id)) : [],
      remainingPassingNoAlert: [...remaining].sort(compare),
      retainedFailed: [...failed].filter((id) => priorIds.includes(id)).sort(compare),
      status: !available ? 'unavailable' : remaining.length ? 'retained' : 'lost',
    });
  }

  alerts.sort((a, b) =>
    compare(JSON.stringify([a.file, a.group, a.alert]), JSON.stringify([b.file, b.group, b.alert])),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_POLARITY_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status:
      before.status === 'unavailable' || before.alerts.some((item) => item.status === 'unavailable')
        ? ('unavailable' as const)
        : ('compared' as const),
    alerts,
  };
}
