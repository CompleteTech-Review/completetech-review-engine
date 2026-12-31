/** Compares retained no-alert expectations with longer Prometheus resolution holds. */
export const ALERT_RESOLUTION_TEST_WINDOW_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_CASES = 20_000;
const MAX_EVALUATIONS = 20_000;
const MAX_TEXT = 1_024;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid alert resolution test window input');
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

export interface AlertResolutionTestWindowRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly previousKeepFiringForMs: number;
  readonly currentKeepFiringForMs: number;
}

/** Missing identity components are retained as inconclusive when names collide. */
export interface AlertResolutionTestWindowCase {
  readonly id: string;
  readonly file?: string | undefined;
  readonly group?: string | undefined;
  readonly alert: string;
  readonly outcome: 'passed' | 'failed';
  readonly expectation: 'no_alert' | 'firing';
  /** A known evaluation at which the alert was firing before inactivity began. */
  readonly priorFiringAtMs?: number | undefined;
  /** First known evaluation where the expression was inactive. */
  readonly firstInactiveAtMs?: number | undefined;
  /** Rule evaluation cadence for the firing and inactive evidence. */
  readonly evaluationIntervalMs?: number | undefined;
  /** Timestamp of the retained no-alert expectation. */
  readonly expectedAtMs?: number | undefined;
  /** Every inactive evaluation from firstInactiveAtMs through expectedAtMs, inclusive. */
  readonly inactiveEvaluationTimesMs?: readonly number[] | undefined;
}

export interface AlertResolutionTestWindowInput {
  readonly rules: readonly AlertResolutionTestWindowRule[];
  readonly cases: readonly AlertResolutionTestWindowCase[];
}

/**
 * Compares normalized firing and inactivity facts against old and new hold durations.
 * It does not parse rule files, run promtool, or evaluate PromQL.
 */
export function compareAlertResolutionTestWindow(input: AlertResolutionTestWindowInput) {
  if (
    !record(input) ||
    !Array.isArray(input.rules) ||
    input.rules.length > MAX_RULES ||
    !Array.isArray(input.cases) ||
    input.cases.length > MAX_CASES
  )
    return invalid();

  const rules: AlertResolutionTestWindowRule[] = [];
  const identities = new Set<string>();
  for (const item of input.rules) {
    if (
      !record(item) ||
      !safePath(item.file) ||
      !safeText(item.group) ||
      !safeText(item.alert) ||
      !safeMs(item.previousKeepFiringForMs) ||
      !safeMs(item.currentKeepFiringForMs)
    )
      return invalid();
    const key = JSON.stringify([item.file, item.group, item.alert]);
    if (identities.has(key)) return invalid();
    identities.add(key);
    rules.push({
      file: item.file as string,
      group: item.group as string,
      alert: item.alert as string,
      previousKeepFiringForMs: item.previousKeepFiringForMs as number,
      currentKeepFiringForMs: item.currentKeepFiringForMs as number,
    });
  }

  const ids = new Set<string>();
  const cases: AlertResolutionTestWindowCase[] = [];
  for (const item of input.cases) {
    if (
      !record(item) ||
      !safeText(item.id) ||
      (item.file !== undefined && !safePath(item.file)) ||
      (item.group !== undefined && !safeText(item.group)) ||
      !safeText(item.alert) ||
      (item.outcome !== 'passed' && item.outcome !== 'failed') ||
      (item.expectation !== 'no_alert' && item.expectation !== 'firing') ||
      (item.priorFiringAtMs !== undefined && !safeMs(item.priorFiringAtMs)) ||
      (item.firstInactiveAtMs !== undefined && !safeMs(item.firstInactiveAtMs)) ||
      (item.evaluationIntervalMs !== undefined &&
        (!safeMs(item.evaluationIntervalMs) || item.evaluationIntervalMs === 0)) ||
      (item.expectedAtMs !== undefined && !safeMs(item.expectedAtMs)) ||
      (item.inactiveEvaluationTimesMs !== undefined &&
        (!Array.isArray(item.inactiveEvaluationTimesMs) ||
          item.inactiveEvaluationTimesMs.length > MAX_EVALUATIONS ||
          !item.inactiveEvaluationTimesMs.every(safeMs)))
    )
      return invalid();
    if (ids.has(item.id as string)) return invalid();
    ids.add(item.id as string);
    cases.push({
      id: item.id as string,
      ...(item.file === undefined ? {} : { file: item.file as string }),
      ...(item.group === undefined ? {} : { group: item.group as string }),
      alert: item.alert as string,
      outcome: item.outcome as 'passed' | 'failed',
      expectation: item.expectation as 'no_alert' | 'firing',
      ...(item.priorFiringAtMs === undefined
        ? {}
        : { priorFiringAtMs: item.priorFiringAtMs as number }),
      ...(item.firstInactiveAtMs === undefined
        ? {}
        : { firstInactiveAtMs: item.firstInactiveAtMs as number }),
      ...(item.evaluationIntervalMs === undefined
        ? {}
        : { evaluationIntervalMs: item.evaluationIntervalMs as number }),
      ...(item.expectedAtMs === undefined ? {} : { expectedAtMs: item.expectedAtMs as number }),
      ...(item.inactiveEvaluationTimesMs === undefined
        ? {}
        : { inactiveEvaluationTimesMs: item.inactiveEvaluationTimesMs as number[] }),
    });
  }

  const alerts = rules.map((rule) => {
    const matching = cases.filter(
      (item) =>
        item.alert === rule.alert &&
        (item.file === undefined || item.file === rule.file) &&
        (item.group === undefined || item.group === rule.group),
    );
    const conflictingExpectations: string[] = [];
    const inconclusiveExpectations: string[] = [];
    for (const item of matching) {
      if (item.outcome !== 'passed' || item.expectation !== 'no_alert') continue;
      const identityMatches = rules.filter(
        (candidate) =>
          candidate.alert === item.alert &&
          (item.file === undefined || candidate.file === item.file) &&
          (item.group === undefined || candidate.group === item.group),
      );
      if (identityMatches.length !== 1 || item.file !== rule.file || item.group !== rule.group) {
        inconclusiveExpectations.push(item.id);
        continue;
      }
      if (
        item.priorFiringAtMs === undefined ||
        item.firstInactiveAtMs === undefined ||
        item.evaluationIntervalMs === undefined ||
        item.expectedAtMs === undefined ||
        item.inactiveEvaluationTimesMs === undefined
      ) {
        inconclusiveExpectations.push(item.id);
        continue;
      }
      const prior = BigInt(item.priorFiringAtMs);
      const inactive = BigInt(item.firstInactiveAtMs);
      const expected = BigInt(item.expectedAtMs);
      const interval = BigInt(item.evaluationIntervalMs);
      if (
        prior >= inactive ||
        (inactive - prior) % interval !== 0n ||
        (expected >= inactive && (expected - inactive) % interval !== 0n) ||
        (expected < inactive && (inactive - expected) % interval !== 0n)
      ) {
        inconclusiveExpectations.push(item.id);
        continue;
      }
      if (expected < inactive) continue;
      const observed = item.inactiveEvaluationTimesMs;
      const tickCount = (expected - inactive) / interval + 1n;
      if (
        tickCount > BigInt(MAX_EVALUATIONS) ||
        BigInt(observed.length) !== tickCount ||
        observed.some((time, index) => BigInt(time) !== inactive + BigInt(index) * interval)
      ) {
        inconclusiveExpectations.push(item.id);
        continue;
      }
      const previousTicks = (BigInt(rule.previousKeepFiringForMs) + interval - 1n) / interval;
      const currentTicks = (BigInt(rule.currentKeepFiringForMs) + interval - 1n) / interval;
      const previouslyResolvedAt = inactive + previousTicks * interval;
      const currentlyResolvedAt = inactive + currentTicks * interval;
      if (previouslyResolvedAt <= expected && expected < currentlyResolvedAt) {
        conflictingExpectations.push(item.id);
      }
    }
    conflictingExpectations.sort(compare);
    inconclusiveExpectations.sort(compare);
    return {
      file: rule.file,
      group: rule.group,
      alert: rule.alert,
      conflictingExpectations,
      inconclusiveExpectations,
    };
  });
  alerts.sort(
    (a, b) => compare(a.file, b.file) || compare(a.group, b.group) || compare(a.alert, b.alert),
  );
  return {
    validatorVersion: ALERT_RESOLUTION_TEST_WINDOW_VERSION,
    evidenceCeiling: 'static_tool' as const,
    alerts,
  };
}
