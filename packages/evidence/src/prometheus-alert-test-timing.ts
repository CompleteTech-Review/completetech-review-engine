/** Finds firing expectations made unreachable by a longer Prometheus alert hold. */
export const PROMETHEUS_ALERT_TEST_TIMING_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_CASES = 20_000;
const MAX_TEXT = 1_024;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert test timing input');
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

export interface PrometheusAlertTimingRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly previousHoldMs: number;
  readonly currentHoldMs: number;
}

/** File and group may be omitted by a normalizer that only retained the alert name. */
export interface PrometheusAlertTimingCase {
  readonly id: string;
  readonly file?: string | undefined;
  readonly group?: string | undefined;
  readonly alert: string;
  readonly outcome: 'passed' | 'failed';
  readonly expectation: 'firing' | 'no_alert';
  /** Timestamp of a known evaluation at which the expression became continuously true. */
  readonly activeFromMs?: number | undefined;
  /** Known rule evaluation cadence. */
  readonly evaluationIntervalMs?: number | undefined;
  /** Timestamp of the firing expectation, which must align to the evaluation phase. */
  readonly expectedAtMs?: number | undefined;
}

export interface PrometheusAlertTestTimingInput {
  readonly rules: readonly PrometheusAlertTimingRule[];
  readonly cases: readonly PrometheusAlertTimingCase[];
}

/**
 * Compares firing expectations against before/after hold durations using only normalized
 * timestamps. It does not parse rule files or evaluate PromQL.
 */
export function comparePrometheusAlertTestTiming(input: PrometheusAlertTestTimingInput) {
  if (
    !record(input) ||
    !Array.isArray(input.rules) ||
    input.rules.length > MAX_RULES ||
    !Array.isArray(input.cases) ||
    input.cases.length > MAX_CASES
  )
    return invalid();

  const rules: PrometheusAlertTimingRule[] = [];
  const identities = new Set<string>();
  for (const rule of input.rules) {
    if (
      !record(rule) ||
      !safePath(rule.file) ||
      !safeText(rule.group) ||
      !safeText(rule.alert) ||
      !safeMs(rule.previousHoldMs) ||
      !safeMs(rule.currentHoldMs)
    )
      return invalid();
    const key = JSON.stringify([rule.file, rule.group, rule.alert]);
    if (identities.has(key)) return invalid();
    identities.add(key);
    rules.push({
      file: rule.file as string,
      group: rule.group as string,
      alert: rule.alert as string,
      previousHoldMs: rule.previousHoldMs as number,
      currentHoldMs: rule.currentHoldMs as number,
    });
  }

  const ids = new Set<string>();
  const cases: PrometheusAlertTimingCase[] = [];
  for (const item of input.cases) {
    if (
      !record(item) ||
      !safeText(item.id) ||
      (item.file !== undefined && !safePath(item.file)) ||
      (item.group !== undefined && !safeText(item.group)) ||
      !safeText(item.alert) ||
      (item.outcome !== 'passed' && item.outcome !== 'failed') ||
      (item.expectation !== 'firing' && item.expectation !== 'no_alert') ||
      (item.activeFromMs !== undefined && !safeMs(item.activeFromMs)) ||
      (item.evaluationIntervalMs !== undefined &&
        (!safeMs(item.evaluationIntervalMs) || item.evaluationIntervalMs === 0)) ||
      (item.expectedAtMs !== undefined && !safeMs(item.expectedAtMs))
    )
      return invalid();
    if (ids.has(item.id)) return invalid();
    ids.add(item.id);
    cases.push({
      id: item.id as string,
      ...(item.file === undefined ? {} : { file: item.file as string }),
      ...(item.group === undefined ? {} : { group: item.group as string }),
      alert: item.alert as string,
      outcome: item.outcome as 'passed' | 'failed',
      expectation: item.expectation as 'firing' | 'no_alert',
      ...(item.activeFromMs === undefined ? {} : { activeFromMs: item.activeFromMs as number }),
      ...(item.evaluationIntervalMs === undefined
        ? {}
        : { evaluationIntervalMs: item.evaluationIntervalMs as number }),
      ...(item.expectedAtMs === undefined ? {} : { expectedAtMs: item.expectedAtMs as number }),
    });
  }

  const results = rules.map((rule) => {
    const matching = cases.filter(
      (item) =>
        item.alert === rule.alert &&
        (item.file === undefined || item.file === rule.file) &&
        (item.group === undefined || item.group === rule.group),
    );
    const ambiguous = matching.some(
      (item) =>
        rules.filter(
          (candidate) =>
            candidate.alert === item.alert &&
            (item.file === undefined || candidate.file === item.file) &&
            (item.group === undefined || candidate.group === item.group),
        ).length !== 1,
    );
    const unreachableExpectations: string[] = [];
    let inconclusive = ambiguous;
    for (const item of matching) {
      if (item.outcome !== 'passed' || item.expectation !== 'firing') continue;
      if (
        item.file !== rule.file ||
        item.group !== rule.group ||
        item.activeFromMs === undefined ||
        item.evaluationIntervalMs === undefined ||
        item.expectedAtMs === undefined
      ) {
        inconclusive = true;
        continue;
      }
      const elapsed = BigInt(item.expectedAtMs) - BigInt(item.activeFromMs);
      const interval = BigInt(item.evaluationIntervalMs);
      if (elapsed < 0n || elapsed % interval !== 0n) {
        inconclusive = true;
        continue;
      }
      const previousHold = BigInt(rule.previousHoldMs);
      const currentHold = BigInt(rule.currentHoldMs);
      const previousTicks = (previousHold + interval - 1n) / interval;
      const currentTicks = (currentHold + interval - 1n) / interval;
      const previousEligible = BigInt(item.activeFromMs) + previousTicks * interval;
      const currentEligible = BigInt(item.activeFromMs) + currentTicks * interval;
      const expectedAt = BigInt(item.expectedAtMs);
      if (previousEligible <= expectedAt && expectedAt < currentEligible) {
        unreachableExpectations.push(item.id);
      }
    }
    unreachableExpectations.sort(compare);
    return {
      file: rule.file,
      group: rule.group,
      alert: rule.alert,
      unreachableExpectations,
      status: inconclusive ? ('inconclusive' as const) : ('complete' as const),
    };
  });
  results.sort(
    (a, b) => compare(a.file, b.file) || compare(a.group, b.group) || compare(a.alert, b.alert),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_TIMING_VERSION,
    evidenceCeiling: 'static_tool' as const,
    alerts: results,
  };
}
