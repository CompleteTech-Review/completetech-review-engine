import {
  comparePrometheusAlertTestTiming,
  type PrometheusAlertTimingCase,
  type PrometheusAlertTimingRule,
} from './prometheus-alert-test-timing.js';
import {
  joinPromtoolRuleTestEvidence,
  type PromtoolRuleTestJoinAlert,
  type PromtoolRuleTestJoinInput,
  type PromtoolRuleTestJoinResult,
} from './promtool-rule-test-join.js';

/** Offline join of promtool rule/test evidence and alert hold timing assessments. */
export const PROMTOOL_FIRING_WINDOW_COVERAGE_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_CASES = 20_000;
const MAX_TIMING_WORK = 1_000_000;
const MAX_TEXT = 1_024;

export type PromtoolAlertTimingEvidence =
  | {
      readonly status: 'available';
      readonly revision: string;
      readonly rules: readonly PrometheusAlertTimingRule[];
      readonly cases: readonly PrometheusAlertTimingCase[];
    }
  | { readonly status: 'unavailable' };

export interface PromtoolFiringWindowCoverageInput extends PromtoolRuleTestJoinInput {
  readonly timing: PromtoolAlertTimingEvidence;
}

export type PromtoolFiringWindowStatus =
  | 'feasible'
  | 'partially_too_early'
  | 'all_too_early'
  | 'unknown'
  | 'no_passing_firing'
  | 'unavailable';

export interface PromtoolFiringWindowAlertId {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

export interface PromtoolFiringWindowCoverageAlert extends PromtoolRuleTestJoinAlert {
  readonly timingStatus: 'complete' | 'inconclusive' | 'missing' | 'unavailable';
  readonly firingWindowStatus: PromtoolFiringWindowStatus;
  readonly allPassingFiringTooEarly: boolean;
  readonly feasiblePassingFiring: readonly string[];
  readonly unreachablePassingFiring: readonly string[];
  readonly unknownPassingFiring: readonly string[];
}

export type PromtoolFiringWindowCoverageStatus =
  'complete' | 'incomplete' | 'unavailable' | 'revision-mismatch';

export interface PromtoolFiringWindowCoverageResult {
  readonly validatorVersion: typeof PROMTOOL_FIRING_WINDOW_COVERAGE_VERSION;
  readonly revision: string;
  readonly evidenceCeiling: 'static_tool';
  readonly status: PromtoolFiringWindowCoverageStatus;
  readonly ruleTestJoinStatus: PromtoolRuleTestJoinResult['status'];
  /** File diagnostics live here once; each alert row points to its file by path. */
  readonly ruleFiles: PromtoolRuleTestJoinResult['ruleFiles'];
  readonly alerts: readonly PromtoolFiringWindowCoverageAlert[];
  readonly alertsWithAllPassingFiringTooEarly: readonly PromtoolFiringWindowAlertId[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid promtool firing window coverage input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const alertKey = (file: string, group: string, alert: string) =>
  JSON.stringify([file, group, alert]);

function hasAlignedTiming(item: PrometheusAlertTimingCase): boolean {
  if (
    item.activeFromMs === undefined ||
    item.evaluationIntervalMs === undefined ||
    item.expectedAtMs === undefined
  ) {
    return false;
  }
  const elapsed = BigInt(item.expectedAtMs) - BigInt(item.activeFromMs);
  const interval = BigInt(item.evaluationIntervalMs);
  return elapsed >= 0n && elapsed % interval === 0n;
}

/**
 * Joins `comparePrometheusAlertTestTiming` to `joinPromtoolRuleTestEvidence` for one
 * revision without executing promtool, evaluating PromQL, or altering timing policy.
 * Original rule-file diagnostics and per-alert tool results remain visible alongside
 * the firing-window assessment.
 */
export function assessPromtoolFiringWindowCoverage(
  input: PromtoolFiringWindowCoverageInput,
): PromtoolFiringWindowCoverageResult {
  if (!isRecord(input) || !isRecord(input.timing)) return invalid();

  const timing = input.timing;
  if (timing.status === 'unavailable') {
    if (Object.keys(timing).some((key) => key !== 'status')) return invalid();
  } else if (timing.status === 'available') {
    if (
      !safeText(timing.revision) ||
      !Array.isArray(timing.rules) ||
      timing.rules.length > MAX_RULES ||
      !Array.isArray(timing.cases) ||
      timing.cases.length > MAX_CASES ||
      timing.rules.length * timing.cases.length > MAX_TIMING_WORK
    ) {
      return invalid();
    }
  } else {
    return invalid();
  }

  const joinResult = joinPromtoolRuleTestEvidence({
    ruleEvidence: input.ruleEvidence,
    changed: input.changed,
    observations: input.observations,
  });

  const timingResult =
    timing.status === 'available'
      ? comparePrometheusAlertTestTiming({ rules: timing.rules, cases: timing.cases })
      : undefined;

  const timingRevisionMismatch =
    timing.status === 'available' && timing.revision !== joinResult.revision;
  const revisionMismatch = joinResult.status === 'revision-mismatch' || timingRevisionMismatch;
  const timingUsable = timing.status === 'available' && !revisionMismatch;

  const timingAlertByKey = new Map(
    (timingUsable && timingResult ? timingResult.alerts : []).map((entry) => [
      alertKey(entry.file, entry.group, entry.alert),
      entry,
    ]),
  );
  const timingCaseById = new Map<string, PrometheusAlertTimingCase>(
    timingUsable && timing.status === 'available'
      ? timing.cases.map((entry) => [entry.id, entry])
      : [],
  );

  const sortedAlerts = [...joinResult.alerts].sort(
    (a, b) => compare(a.file, b.file) || compare(a.group, b.group) || compare(a.alert, b.alert),
  );

  const alerts: PromtoolFiringWindowCoverageAlert[] = sortedAlerts.map((alert) => {
    if (!timingUsable || alert.testStatus === 'unavailable') {
      return {
        ...alert,
        timingStatus: 'unavailable',
        firingWindowStatus: 'unavailable',
        allPassingFiringTooEarly: false,
        feasiblePassingFiring: [],
        unreachablePassingFiring: [],
        unknownPassingFiring: [...alert.passingFiring],
      };
    }

    const timingAlert = timingAlertByKey.get(alertKey(alert.file, alert.group, alert.alert));
    if (alert.passingFiring.length === 0) {
      return {
        ...alert,
        timingStatus: timingAlert ? timingAlert.status : 'missing',
        firingWindowStatus: 'no_passing_firing',
        allPassingFiringTooEarly: false,
        feasiblePassingFiring: [],
        unreachablePassingFiring: [],
        unknownPassingFiring: [],
      };
    }

    if (!timingAlert) {
      return {
        ...alert,
        timingStatus: 'missing',
        firingWindowStatus: 'unknown',
        allPassingFiringTooEarly: false,
        feasiblePassingFiring: [],
        unreachablePassingFiring: [],
        unknownPassingFiring: [...alert.passingFiring],
      };
    }

    const unreachableSet = new Set(timingAlert.unreachableExpectations);
    const feasiblePassingFiring: string[] = [];
    const unreachablePassingFiring: string[] = [];
    const unknownPassingFiring: string[] = [];
    for (const caseId of alert.passingFiring) {
      const timingCase = timingCaseById.get(caseId);
      if (
        !timingCase ||
        timingCase.file !== alert.file ||
        timingCase.group !== alert.group ||
        timingCase.alert !== alert.alert ||
        timingCase.outcome !== 'passed' ||
        timingCase.expectation !== 'firing' ||
        !hasAlignedTiming(timingCase)
      ) {
        unknownPassingFiring.push(caseId);
      } else if (unreachableSet.has(caseId)) {
        unreachablePassingFiring.push(caseId);
      } else {
        feasiblePassingFiring.push(caseId);
      }
    }

    const firingWindowStatus: PromtoolFiringWindowStatus =
      timingAlert.status !== 'complete' || unknownPassingFiring.length > 0
        ? 'unknown'
        : feasiblePassingFiring.length === 0
          ? 'all_too_early'
          : unreachablePassingFiring.length > 0
            ? 'partially_too_early'
            : 'feasible';

    return {
      ...alert,
      timingStatus: timingAlert.status,
      firingWindowStatus,
      allPassingFiringTooEarly: firingWindowStatus === 'all_too_early',
      feasiblePassingFiring,
      unreachablePassingFiring,
      unknownPassingFiring,
    };
  });

  const alertsWithAllPassingFiringTooEarly: PromtoolFiringWindowAlertId[] = alerts
    .filter((alert) => alert.allPassingFiringTooEarly)
    .map(({ file, group, alert }) => ({ file, group, alert }));

  const status: PromtoolFiringWindowCoverageStatus = revisionMismatch
    ? 'revision-mismatch'
    : joinResult.status === 'unavailable' || timing.status === 'unavailable'
      ? 'unavailable'
      : joinResult.status === 'complete' &&
          alerts.every(
            (alert) =>
              alert.firingWindowStatus !== 'unknown' && alert.firingWindowStatus !== 'unavailable',
          )
        ? 'complete'
        : 'incomplete';

  return {
    validatorVersion: PROMTOOL_FIRING_WINDOW_COVERAGE_VERSION,
    revision: joinResult.revision,
    evidenceCeiling: 'static_tool',
    status,
    ruleTestJoinStatus: joinResult.status,
    ruleFiles: joinResult.ruleFiles,
    alerts,
    alertsWithAllPassingFiringTooEarly,
  };
}
