/**
 * Compares when a continuously true Prometheus alert can first become eligible to fire across
 * explicit, caller-normalized group evaluation intervals and alert `for` durations. No PromQL
 * evaluation, YAML parsing, runtime outage assumptions, or promtool execution is performed.
 */
export const PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION = '1.0.0';

export const PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS = {
  maxGroups: 2_000,
  maxAlerts: 5_000,
  maxDelayedOutput: 1_000,
  maxUnresolvedOutput: 1_000,
  maxLocationsPerEntry: 50,
  maxNameLength: 512,
  maxFileLength: 1_024,
  maxDurationLength: 64,
  maxDurationMs: Number.MAX_SAFE_INTEGER,
} as const;

const MAX_DURATION_MS = BigInt(PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxDurationMs);

const UNIT_MS = {
  y: 365n * 24n * 60n * 60n * 1_000n,
  w: 7n * 24n * 60n * 60n * 1_000n,
  d: 24n * 60n * 60n * 1_000n,
  h: 60n * 60n * 1_000n,
  m: 60n * 1_000n,
  s: 1_000n,
  ms: 1n,
} as const;

const PROMETHEUS_DURATION =
  /^(?:(\d+)y)?(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?:(\d+)ms)?$/;

const TOP_LEVEL_KEYS = new Set(['base', 'head']);
const INCOMPLETE_INVENTORY_KEYS = new Set(['status']);
const COMPLETE_INVENTORY_KEYS = new Set(['status', 'groups', 'alerts', 'globalEvaluationInterval']);
const FIXED_OBSERVATION_KEYS = new Set(['status', 'duration']);
const STATUS_ONLY_KEYS = new Set(['status']);
const GROUP_KEYS = new Set(['ruleset', 'group', 'file', 'line', 'interval', 'effectiveInterval']);
const ALERT_KEYS = new Set(['ruleset', 'group', 'alert', 'file', 'line', 'forDuration']);
const CALCULATION_KEYS = new Set(['evaluationInterval', 'forDuration']);

export type PrometheusHoldDurationObservation =
  | { readonly status: 'fixed'; readonly duration: string }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

export type PrometheusGlobalEvaluationInterval =
  { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };

export interface PrometheusAlertHoldSamplingLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusAlertHoldGroupDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly file: string;
  readonly line: number;
  readonly interval?: PrometheusHoldDurationObservation;
  readonly effectiveInterval?: PrometheusHoldDurationObservation;
}

export interface PrometheusAlertHoldRuleDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
  readonly forDuration?: PrometheusHoldDurationObservation;
}

export type PrometheusAlertHoldSamplingInventory =
  | {
      readonly status: 'complete';
      readonly groups: readonly PrometheusAlertHoldGroupDeclaration[];
      readonly alerts: readonly PrometheusAlertHoldRuleDeclaration[];
      readonly globalEvaluationInterval?: PrometheusGlobalEvaluationInterval;
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusAlertHoldSamplingInput {
  readonly base: PrometheusAlertHoldSamplingInventory;
  readonly head: PrometheusAlertHoldSamplingInventory;
}

export interface PrometheusAlertHoldEvaluationTiming {
  readonly evaluationIntervalMs: number;
  readonly holdDurationMs: number;
  readonly intervalsAfterFirstTrue: number;
  readonly earliestFireOffsetMs: number;
}

export interface PrometheusAlertHoldSamplingSnapshot extends PrometheusAlertHoldEvaluationTiming {
  readonly intervalSource: 'group' | 'effective' | 'global_default';
  readonly holdSource: 'fixed' | 'omitted';
  readonly ruleLocation: PrometheusAlertHoldSamplingLocation;
  readonly groupLocation: PrometheusAlertHoldSamplingLocation;
}

export interface PrometheusAlertHoldSamplingDelay {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly delayDeltaMs: number;
  readonly declaredHoldDeltaMs: number;
  readonly declaredHoldDecreased: boolean;
  readonly previous: PrometheusAlertHoldSamplingSnapshot;
  readonly current: PrometheusAlertHoldSamplingSnapshot;
  readonly policyDecision: 'not_evaluated';
}

export type PrometheusAlertHoldSamplingUnresolvedReason =
  | 'duplicate-alert-identity'
  | 'duplicate-group-identity'
  | 'missing-group-interval'
  | 'unknown-group-interval'
  | 'unknown-for-duration';

export interface PrometheusAlertHoldSamplingUnresolved {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly reason: PrometheusAlertHoldSamplingUnresolvedReason;
  readonly previousRuleLocations: readonly PrometheusAlertHoldSamplingLocation[];
  readonly currentRuleLocations: readonly PrometheusAlertHoldSamplingLocation[];
  readonly previousGroupLocations: readonly PrometheusAlertHoldSamplingLocation[];
  readonly currentGroupLocations: readonly PrometheusAlertHoldSamplingLocation[];
  readonly locationsTruncated: boolean;
}

export interface PrometheusAlertHoldSamplingSummary {
  readonly retainedAlerts: number;
  readonly comparedAlerts: number;
  readonly delayedAlerts: number;
  readonly earlierAlerts: number;
  readonly unchangedAlerts: number;
  readonly unresolvedAlerts: number;
}

export type PrometheusAlertHoldSamplingResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly summary: PrometheusAlertHoldSamplingSummary;
      readonly delayed: readonly PrometheusAlertHoldSamplingDelay[];
      readonly totalDelayed: number;
      readonly delayedTruncated: boolean;
      readonly unresolved: readonly PrometheusAlertHoldSamplingUnresolved[];
      readonly totalUnresolved: number;
      readonly unresolvedTruncated: boolean;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly summary: PrometheusAlertHoldSamplingSummary;
      readonly delayed: readonly [];
      readonly totalDelayed: 0;
      readonly delayedTruncated: false;
      readonly unresolved: readonly [];
      readonly totalUnresolved: 0;
      readonly unresolvedTruncated: false;
    };

type NormalizedDurationObservation =
  | { readonly status: 'fixed'; readonly durationMs: bigint }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

type ResolvedGroupInterval =
  | {
      readonly status: 'fixed';
      readonly intervalMs: bigint;
      readonly source: 'group' | 'effective' | 'global_default';
    }
  | { readonly status: 'missing' }
  | { readonly status: 'unknown' };

type ResolvedAlertHold =
  | { readonly status: 'fixed'; readonly holdMs: bigint; readonly source: 'fixed' | 'omitted' }
  | { readonly status: 'unknown' };

interface NormalizedGroupDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly file: string;
  readonly line: number;
  readonly resolvedInterval: ResolvedGroupInterval;
}

interface NormalizedAlertDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
  readonly resolvedHold: ResolvedAlertHold;
}

interface ExactTimingBigInt {
  readonly evaluationIntervalMs: bigint;
  readonly holdDurationMs: bigint;
  readonly intervalsAfterFirstTrue: bigint;
  readonly earliestFireOffsetMs: bigint;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareLocation(
  a: PrometheusAlertHoldSamplingLocation,
  b: PrometheusAlertHoldSamplingLocation,
): number {
  return compareText(a.file, b.file) || a.line - b.line;
}

function compareIdentity(
  a: { readonly ruleset: string; readonly group: string; readonly alert: string },
  b: { readonly ruleset: string; readonly group: string; readonly alert: string },
): number {
  return (
    compareText(a.ruleset, b.ruleset) ||
    compareText(a.group, b.group) ||
    compareText(a.alert, b.alert)
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid();
  }
}

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxNameLength &&
    !hasControlChar(value) &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxFileLength &&
    !hasControlChar(value) &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function parseFixedDurationMsBigInt(raw: unknown, requirePositive: boolean): bigint {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxDurationLength
  ) {
    return invalid();
  }

  let totalMs: bigint;
  if (raw === '0') {
    totalMs = 0n;
  } else {
    const match = PROMETHEUS_DURATION.exec(raw);
    if (!match) return invalid();
    const [, years, weeks, days, hours, minutes, seconds, millis] = match;
    totalMs = 0n;
    if (years !== undefined) totalMs += BigInt(years) * UNIT_MS.y;
    if (weeks !== undefined) totalMs += BigInt(weeks) * UNIT_MS.w;
    if (days !== undefined) totalMs += BigInt(days) * UNIT_MS.d;
    if (hours !== undefined) totalMs += BigInt(hours) * UNIT_MS.h;
    if (minutes !== undefined) totalMs += BigInt(minutes) * UNIT_MS.m;
    if (seconds !== undefined) totalMs += BigInt(seconds) * UNIT_MS.s;
    if (millis !== undefined) totalMs += BigInt(millis) * UNIT_MS.ms;
  }

  if (totalMs > MAX_DURATION_MS) return invalid();
  if (requirePositive && totalMs <= 0n) return invalid();
  return totalMs;
}

function normalizeDurationObservation(
  value: unknown,
  requirePositive: boolean,
): NormalizedDurationObservation {
  if (value === undefined) return { status: 'unknown' };
  if (!isPlainRecord(value)) return invalid();
  if (value.status === 'omitted') {
    assertAllowedKeys(value, STATUS_ONLY_KEYS);
    return { status: 'omitted' };
  }
  if (value.status === 'unknown') {
    assertAllowedKeys(value, STATUS_ONLY_KEYS);
    return { status: 'unknown' };
  }
  if (value.status === 'fixed') {
    assertAllowedKeys(value, FIXED_OBSERVATION_KEYS);
    return {
      status: 'fixed',
      durationMs: parseFixedDurationMsBigInt(value.duration, requirePositive),
    };
  }
  return invalid();
}

function normalizeGlobalEvaluationInterval(value: unknown): bigint | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) return invalid();
  if (value.status === 'unknown') {
    assertAllowedKeys(value, STATUS_ONLY_KEYS);
    return undefined;
  }
  if (value.status === 'fixed') {
    assertAllowedKeys(value, FIXED_OBSERVATION_KEYS);
    return parseFixedDurationMsBigInt(value.duration, true);
  }
  return invalid();
}

function resolveGroupInterval(
  interval: NormalizedDurationObservation,
  effectiveInterval: NormalizedDurationObservation | undefined,
  globalDefaultMs: bigint | undefined,
): ResolvedGroupInterval {
  if (interval.status === 'fixed') {
    if (
      effectiveInterval?.status === 'fixed' &&
      effectiveInterval.durationMs !== interval.durationMs
    ) {
      return invalid();
    }
    return { status: 'fixed', intervalMs: interval.durationMs, source: 'group' };
  }
  if (interval.status === 'unknown') {
    return { status: 'unknown' };
  }
  // interval.status === 'omitted'
  if (effectiveInterval?.status === 'fixed') {
    return { status: 'fixed', intervalMs: effectiveInterval.durationMs, source: 'effective' };
  }
  if (effectiveInterval?.status === 'unknown') {
    return { status: 'unknown' };
  }
  if (globalDefaultMs !== undefined) {
    return { status: 'fixed', intervalMs: globalDefaultMs, source: 'global_default' };
  }
  return { status: 'missing' };
}

function resolveAlertHold(forDuration: NormalizedDurationObservation): ResolvedAlertHold {
  if (forDuration.status === 'fixed') {
    return { status: 'fixed', holdMs: forDuration.durationMs, source: 'fixed' };
  }
  if (forDuration.status === 'omitted') {
    return { status: 'fixed', holdMs: 0n, source: 'omitted' };
  }
  return { status: 'unknown' };
}

function groupKey(ruleset: string, group: string): string {
  return JSON.stringify([ruleset, group]);
}

function alertKey(ruleset: string, group: string, alert: string): string {
  return JSON.stringify([ruleset, group, alert]);
}

function normalizeInventory(value: unknown):
  | {
      readonly status: 'complete';
      readonly groups: ReadonlyMap<string, readonly NormalizedGroupDeclaration[]>;
      readonly alerts: ReadonlyMap<string, readonly NormalizedAlertDeclaration[]>;
    }
  | { readonly status: 'omitted' | 'parse_failed' } {
  if (!isPlainRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    assertAllowedKeys(value, INCOMPLETE_INVENTORY_KEYS);
    return { status: value.status };
  }
  if (value.status !== 'complete') return invalid();
  assertAllowedKeys(value, COMPLETE_INVENTORY_KEYS);

  if (
    !Array.isArray(value.groups) ||
    value.groups.length > PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxGroups ||
    !Array.isArray(value.alerts) ||
    value.alerts.length > PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxAlerts
  ) {
    return invalid();
  }

  const globalDefaultMs = normalizeGlobalEvaluationInterval(value.globalEvaluationInterval);
  const groupLocations = new Set<string>();
  const groups = new Map<string, NormalizedGroupDeclaration[]>();

  for (let i = 0; i < value.groups.length; i++) {
    if (!(i in value.groups)) return invalid();
    const candidate: unknown = value.groups[i];
    if (!isPlainRecord(candidate)) return invalid();
    assertAllowedKeys(candidate, GROUP_KEYS);
    if (
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validFile(candidate.file) ||
      !validLine(candidate.line)
    ) {
      return invalid();
    }

    const exactLocationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.file,
      candidate.line,
    ]);
    if (groupLocations.has(exactLocationKey)) return invalid();
    groupLocations.add(exactLocationKey);

    const interval = normalizeDurationObservation(candidate.interval, true);
    const effectiveInterval =
      candidate.effectiveInterval !== undefined
        ? normalizeDurationObservation(candidate.effectiveInterval, true)
        : undefined;

    const normalized: NormalizedGroupDeclaration = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      file: candidate.file,
      line: candidate.line,
      resolvedInterval: resolveGroupInterval(interval, effectiveInterval, globalDefaultMs),
    };
    const key = groupKey(normalized.ruleset, normalized.group);
    const list = groups.get(key);
    if (list) list.push(normalized);
    else groups.set(key, [normalized]);
  }

  const alertLocations = new Set<string>();
  const alerts = new Map<string, NormalizedAlertDeclaration[]>();

  for (let i = 0; i < value.alerts.length; i++) {
    if (!(i in value.alerts)) return invalid();
    const candidate: unknown = value.alerts[i];
    if (!isPlainRecord(candidate)) return invalid();
    assertAllowedKeys(candidate, ALERT_KEYS);
    if (
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.alert) ||
      !validFile(candidate.file) ||
      !validLine(candidate.line)
    ) {
      return invalid();
    }

    const exactLocationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.alert,
      candidate.file,
      candidate.line,
    ]);
    if (alertLocations.has(exactLocationKey)) return invalid();
    alertLocations.add(exactLocationKey);

    const forDuration = normalizeDurationObservation(candidate.forDuration, false);

    const normalized: NormalizedAlertDeclaration = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      alert: candidate.alert,
      file: candidate.file,
      line: candidate.line,
      resolvedHold: resolveAlertHold(forDuration),
    };
    const key = alertKey(normalized.ruleset, normalized.group, normalized.alert);
    const list = alerts.get(key);
    if (list) list.push(normalized);
    else alerts.set(key, [normalized]);
  }

  return { status: 'complete', groups, alerts };
}

function computeExactTimingBigInt(intervalMs: bigint, holdMs: bigint): ExactTimingBigInt {
  // For holdMs = 0n and intervalMs >= 1n: (0n + intervalMs - 1n) / intervalMs === 0n.
  // For holdMs > 0n: ceil(holdMs / intervalMs) === (holdMs + intervalMs - 1n) / intervalMs.
  const intervalsAfterFirstTrue = (holdMs + intervalMs - 1n) / intervalMs;
  const earliestFireOffsetMs = intervalsAfterFirstTrue * intervalMs;
  if (earliestFireOffsetMs > MAX_DURATION_MS) return invalid();
  return {
    evaluationIntervalMs: intervalMs,
    holdDurationMs: holdMs,
    intervalsAfterFirstTrue,
    earliestFireOffsetMs,
  };
}

function toTimingNumbers(timing: ExactTimingBigInt): PrometheusAlertHoldEvaluationTiming {
  return {
    evaluationIntervalMs: Number(timing.evaluationIntervalMs),
    holdDurationMs: Number(timing.holdDurationMs),
    intervalsAfterFirstTrue: Number(timing.intervalsAfterFirstTrue),
    earliestFireOffsetMs: Number(timing.earliestFireOffsetMs),
  };
}

function sortedBoundedLocations(
  declarations: readonly { readonly file: string; readonly line: number }[],
): {
  readonly locations: readonly PrometheusAlertHoldSamplingLocation[];
  readonly truncated: boolean;
} {
  const sorted = declarations.map(({ file, line }) => ({ file, line })).sort(compareLocation);
  const limit = PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxLocationsPerEntry;
  if (sorted.length > limit) {
    return { locations: sorted.slice(0, limit), truncated: true };
  }
  return { locations: sorted, truncated: false };
}

/**
 * Calculates the earliest eligible firing evaluation relative to the first true sample using
 * exact integer millisecond arithmetic.
 */
export function calculateEarliestAlertEvaluation(input: {
  readonly evaluationInterval: string;
  readonly forDuration: string;
}): PrometheusAlertHoldEvaluationTiming {
  if (!isPlainRecord(input)) return invalid();
  assertAllowedKeys(input, CALCULATION_KEYS);
  const intervalMs = parseFixedDurationMsBigInt(input.evaluationInterval, true);
  const holdMs = parseFixedDurationMsBigInt(input.forDuration, false);
  return toTimingNumbers(computeExactTimingBigInt(intervalMs, holdMs));
}

/**
 * Compares earliest eligible firing offsets for retained Prometheus alerts across two complete,
 * caller-normalized inventories of group evaluation intervals and alert `for` durations.
 */
export function comparePrometheusAlertHoldSampling(
  input: PrometheusAlertHoldSamplingInput,
): PrometheusAlertHoldSamplingResult {
  if (!isPlainRecord(input)) return invalid();
  assertAllowedKeys(input, TOP_LEVEL_KEYS);

  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      summary: {
        retainedAlerts: 0,
        comparedAlerts: 0,
        delayedAlerts: 0,
        earlierAlerts: 0,
        unchangedAlerts: 0,
        unresolvedAlerts: 0,
      },
      delayed: [],
      totalDelayed: 0,
      delayedTruncated: false,
      unresolved: [],
      totalUnresolved: 0,
      unresolvedTruncated: false,
    };
  }

  const allDelayed: PrometheusAlertHoldSamplingDelay[] = [];
  const allUnresolved: PrometheusAlertHoldSamplingUnresolved[] = [];
  let retainedAlerts = 0;
  let comparedAlerts = 0;
  let earlierAlerts = 0;
  let unchangedAlerts = 0;

  for (const [key, baseAlerts] of base.alerts) {
    const headAlerts = head.alerts.get(key);
    if (!headAlerts) continue;

    retainedAlerts += 1;
    const first = baseAlerts[0]!;
    const gKey = groupKey(first.ruleset, first.group);
    const baseGroups = base.groups.get(gKey) ?? [];
    const headGroups = head.groups.get(gKey) ?? [];

    const pushUnresolved = (reason: PrometheusAlertHoldSamplingUnresolvedReason): void => {
      const prevRules = sortedBoundedLocations(baseAlerts);
      const currRules = sortedBoundedLocations(headAlerts);
      const prevGroups = sortedBoundedLocations(baseGroups);
      const currGroups = sortedBoundedLocations(headGroups);
      allUnresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.alert,
        reason,
        previousRuleLocations: prevRules.locations,
        currentRuleLocations: currRules.locations,
        previousGroupLocations: prevGroups.locations,
        currentGroupLocations: currGroups.locations,
        locationsTruncated:
          prevRules.truncated ||
          currRules.truncated ||
          prevGroups.truncated ||
          currGroups.truncated,
      });
    };

    if (baseAlerts.length > 1 || headAlerts.length > 1) {
      pushUnresolved('duplicate-alert-identity');
      continue;
    }
    if (baseGroups.length > 1 || headGroups.length > 1) {
      pushUnresolved('duplicate-group-identity');
      continue;
    }

    const baseAlert = baseAlerts[0]!;
    const headAlert = headAlerts[0]!;
    const baseGroup = baseGroups[0];
    const headGroup = headGroups[0];

    if (
      !baseGroup ||
      !headGroup ||
      baseGroup.resolvedInterval.status === 'missing' ||
      headGroup.resolvedInterval.status === 'missing'
    ) {
      pushUnresolved('missing-group-interval');
      continue;
    }

    if (
      baseGroup.resolvedInterval.status === 'unknown' ||
      headGroup.resolvedInterval.status === 'unknown'
    ) {
      pushUnresolved('unknown-group-interval');
      continue;
    }

    if (
      baseAlert.resolvedHold.status === 'unknown' ||
      headAlert.resolvedHold.status === 'unknown'
    ) {
      pushUnresolved('unknown-for-duration');
      continue;
    }

    const previousTiming = computeExactTimingBigInt(
      baseGroup.resolvedInterval.intervalMs,
      baseAlert.resolvedHold.holdMs,
    );
    const currentTiming = computeExactTimingBigInt(
      headGroup.resolvedInterval.intervalMs,
      headAlert.resolvedHold.holdMs,
    );

    comparedAlerts += 1;

    if (currentTiming.earliestFireOffsetMs > previousTiming.earliestFireOffsetMs) {
      const delayDeltaMs = Number(
        currentTiming.earliestFireOffsetMs - previousTiming.earliestFireOffsetMs,
      );
      const declaredHoldDeltaMs = Number(
        currentTiming.holdDurationMs - previousTiming.holdDurationMs,
      );
      allDelayed.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.alert,
        delayDeltaMs,
        declaredHoldDeltaMs,
        declaredHoldDecreased: currentTiming.holdDurationMs < previousTiming.holdDurationMs,
        previous: {
          ...toTimingNumbers(previousTiming),
          intervalSource: baseGroup.resolvedInterval.source,
          holdSource: baseAlert.resolvedHold.source,
          ruleLocation: { file: baseAlert.file, line: baseAlert.line },
          groupLocation: { file: baseGroup.file, line: baseGroup.line },
        },
        current: {
          ...toTimingNumbers(currentTiming),
          intervalSource: headGroup.resolvedInterval.source,
          holdSource: headAlert.resolvedHold.source,
          ruleLocation: { file: headAlert.file, line: headAlert.line },
          groupLocation: { file: headGroup.file, line: headGroup.line },
        },
        policyDecision: 'not_evaluated',
      });
    } else if (currentTiming.earliestFireOffsetMs < previousTiming.earliestFireOffsetMs) {
      earlierAlerts += 1;
    } else {
      unchangedAlerts += 1;
    }
  }

  allDelayed.sort(compareIdentity);
  allUnresolved.sort(compareIdentity);

  const totalDelayed = allDelayed.length;
  const delayedTruncated = totalDelayed > PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxDelayedOutput;
  const delayed = delayedTruncated
    ? allDelayed.slice(0, PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxDelayedOutput)
    : allDelayed;

  const totalUnresolved = allUnresolved.length;
  const unresolvedTruncated =
    totalUnresolved > PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxUnresolvedOutput;
  const unresolved = unresolvedTruncated
    ? allUnresolved.slice(0, PROMETHEUS_ALERT_HOLD_SAMPLING_LIMITS.maxUnresolvedOutput)
    : allUnresolved;

  return {
    validatorVersion: PROMETHEUS_ALERT_HOLD_SAMPLING_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    summary: {
      retainedAlerts,
      comparedAlerts,
      delayedAlerts: totalDelayed,
      earlierAlerts,
      unchangedAlerts,
      unresolvedAlerts: totalUnresolved,
    },
    delayed,
    totalDelayed,
    delayedTruncated,
    unresolved,
    totalUnresolved,
    unresolvedTruncated,
  };
}
