/**
 * Compares caller-normalized Prometheus alert range selectors against scrape schedule
 * observations using exact duration arithmetic in the left-open, right-closed window
 * `(evaluationOffset - lookback, evaluationOffset]`. No PromQL parsing, YAML parsing,
 * promtool execution, missing-sample inference, or alert-firing claims are performed.
 */
export const PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const SELECTOR_LIMIT = 20_000;
const SCHEDULE_LIMIT = 10_000;
const MAX_DURATION_LENGTH = 64;
const MAX_DURATION_MS = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_MIN_SAMPLES = 1_000_000;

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

export type PrometheusDurationObservation =
  { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };

export interface PrometheusScrapeScheduleObservation {
  readonly job: string;
  readonly interval: PrometheusDurationObservation;
  readonly alignment: PrometheusDurationObservation;
}

export interface PrometheusAlertLookbackSelector {
  readonly selectorId: string;
  readonly job: string;
  readonly operation: string;
  readonly minSamples: number;
  readonly lookback: PrometheusDurationObservation;
  readonly evaluationOffset?: PrometheusDurationObservation;
}

export interface PrometheusAlertLookbackRule {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
  readonly selectors: readonly PrometheusAlertLookbackSelector[];
}

export type PrometheusAlertLookbackInventory =
  | {
      readonly status: 'complete';
      readonly scrapeSchedules: readonly PrometheusScrapeScheduleObservation[];
      readonly rules: readonly PrometheusAlertLookbackRule[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusAlertLookbackLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusAlertLookbackWindowCount {
  readonly lookbackMs: number;
  readonly intervalMs: number;
  readonly minPossibleSamples: number;
  readonly maxPossibleSamples: number;
  readonly exactSamples?: number;
}

export type PrometheusAlertLookbackTrigger =
  'scrape-interval-increased' | 'lookback-shortened' | 'both' | 'unchanged';

export interface PrometheusAlertLookbackFinding {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly selectorId: string;
  readonly job: string;
  readonly operation: string;
  readonly minSamples: number;
  readonly classification: 'impossible' | 'alignment_dependent';
  readonly meetsMinimum: boolean;
  readonly trigger: PrometheusAlertLookbackTrigger;
  readonly previous?: PrometheusAlertLookbackWindowCount;
  readonly current: PrometheusAlertLookbackWindowCount;
  readonly previousLocations: readonly PrometheusAlertLookbackLocation[];
  readonly currentLocations: readonly PrometheusAlertLookbackLocation[];
  readonly alertFired: 'not_evaluated';
  readonly policyDecision: 'not_evaluated';
}

export type PrometheusAlertLookbackInconclusiveReason =
  | 'missing-scrape-schedule'
  | 'unknown-scrape-interval'
  | 'unknown-lookback'
  | 'unknown-alignment'
  | 'unknown-evaluation-offset'
  | 'ambiguous-scrape-schedule'
  | 'ambiguous-rule-declaration';

export interface PrometheusAlertLookbackUnresolved {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly selectorId: string;
  readonly job: string;
  readonly operation: string;
  readonly minSamples: number;
  readonly reason: PrometheusAlertLookbackInconclusiveReason;
  readonly previousLocations: readonly PrometheusAlertLookbackLocation[];
  readonly currentLocations: readonly PrometheusAlertLookbackLocation[];
}

export type PrometheusAlertLookbackResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'analyzed';
      readonly impossible: readonly PrometheusAlertLookbackFinding[];
      readonly alignmentDependent: readonly PrometheusAlertLookbackFinding[];
      readonly unresolved: readonly PrometheusAlertLookbackUnresolved[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly impossible: readonly [];
      readonly alignmentDependent: readonly [];
      readonly unresolved: readonly [];
    };

type NormalizedDuration =
  { readonly status: 'fixed'; readonly durationMs: bigint } | { readonly status: 'unknown' };

interface NormalizedSchedule {
  readonly job: string;
  readonly interval: NormalizedDuration;
  readonly alignment: NormalizedDuration;
}

interface NormalizedSelectorEntry {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly selectorId: string;
  readonly job: string;
  readonly operation: string;
  readonly minSamples: number;
  readonly lookback: NormalizedDuration;
  readonly evaluationOffset: NormalizedDuration;
  readonly file: string;
  readonly line: number;
}

interface WindowEvaluation {
  readonly kind: 'sufficient' | 'alignment_dependent' | 'impossible';
  readonly meetsMinimum: boolean;
  readonly counts: PrometheusAlertLookbackWindowCount;
}

type SelectorEvaluation =
  | WindowEvaluation
  | { readonly kind: 'inconclusive'; readonly reason: PrometheusAlertLookbackInconclusiveReason };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareLocation(
  a: PrometheusAlertLookbackLocation,
  b: PrometheusAlertLookbackLocation,
): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}

function compareIdentity(
  a: {
    readonly ruleset: string;
    readonly group: string;
    readonly alert: string;
    readonly selectorId: string;
  },
  b: {
    readonly ruleset: string;
    readonly group: string;
    readonly alert: string;
    readonly selectorId: string;
  },
): number {
  return (
    compareNames(a.ruleset, b.ruleset) ||
    compareNames(a.group, b.group) ||
    compareNames(a.alert, b.alert) ||
    compareNames(a.selectorId, b.selectorId)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function parseFixedDurationMs(raw: unknown): bigint {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_DURATION_LENGTH) {
    return invalid();
  }
  if (raw === '0') return 0n;

  const match = PROMETHEUS_DURATION.exec(raw);
  if (!match) return invalid();

  const [, years, weeks, days, hours, minutes, seconds, millis] = match;
  let totalMs = 0n;
  if (years !== undefined) totalMs += BigInt(years) * UNIT_MS.y;
  if (weeks !== undefined) totalMs += BigInt(weeks) * UNIT_MS.w;
  if (days !== undefined) totalMs += BigInt(days) * UNIT_MS.d;
  if (hours !== undefined) totalMs += BigInt(hours) * UNIT_MS.h;
  if (minutes !== undefined) totalMs += BigInt(minutes) * UNIT_MS.m;
  if (seconds !== undefined) totalMs += BigInt(seconds) * UNIT_MS.s;
  if (millis !== undefined) totalMs += BigInt(millis) * UNIT_MS.ms;

  if (totalMs > MAX_DURATION_MS) return invalid();
  return totalMs;
}

function normalizeDuration(value: unknown, requirePositive = false): NormalizedDuration {
  if (value === undefined) return { status: 'unknown' };
  if (!isRecord(value)) return invalid();
  if (value.status === 'unknown') return { status: 'unknown' };
  if (value.status === 'fixed') {
    const durationMs = parseFixedDurationMs(value.duration);
    if (requirePositive && durationMs <= 0n) return invalid();
    return { status: 'fixed', durationMs };
  }
  return invalid();
}

function floorDiv(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder !== 0n && remainder < 0n !== denominator < 0n) {
    return quotient - 1n;
  }
  return quotient;
}

function selectorKey(entry: {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly selectorId: string;
}): string {
  return JSON.stringify([entry.ruleset, entry.group, entry.alert, entry.selectorId]);
}

function sameDuration(a: NormalizedDuration, b: NormalizedDuration): boolean {
  if (a.status !== b.status) return false;
  if (a.status === 'unknown' || b.status === 'unknown') return true;
  return a.durationMs === b.durationMs;
}

function sameSchedule(a: NormalizedSchedule, b: NormalizedSchedule): boolean {
  return sameDuration(a.interval, b.interval) && sameDuration(a.alignment, b.alignment);
}

function sameSelectorSpec(a: NormalizedSelectorEntry, b: NormalizedSelectorEntry): boolean {
  return (
    a.job === b.job &&
    a.operation === b.operation &&
    a.minSamples === b.minSamples &&
    sameDuration(a.lookback, b.lookback) &&
    sameDuration(a.evaluationOffset, b.evaluationOffset)
  );
}

function normalizeInventory(value: unknown):
  | {
      readonly status: 'complete';
      readonly schedules: Map<string, NormalizedSchedule[]>;
      readonly selectors: Map<string, NormalizedSelectorEntry[]>;
    }
  | { readonly status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.scrapeSchedules) ||
    value.scrapeSchedules.length > SCHEDULE_LIMIT ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT
  ) {
    return invalid();
  }

  const schedules = new Map<string, NormalizedSchedule[]>();
  for (const candidate of value.scrapeSchedules) {
    if (!isRecord(candidate) || !validName(candidate.job)) {
      return invalid();
    }
    const normalized: NormalizedSchedule = {
      job: candidate.job,
      interval: normalizeDuration(candidate.interval, true),
      alignment: normalizeDuration(candidate.alignment),
    };
    const existing = schedules.get(normalized.job);
    if (existing) existing.push(normalized);
    else schedules.set(normalized.job, [normalized]);
  }

  const ruleLocations = new Set<string>();
  const selectors = new Map<string, NormalizedSelectorEntry[]>();
  let totalSelectors = 0;

  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.alert) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1 ||
      !Array.isArray(candidate.selectors)
    ) {
      return invalid();
    }

    const locationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.alert,
      candidate.file,
      candidate.line,
    ]);
    if (ruleLocations.has(locationKey)) return invalid();
    ruleLocations.add(locationKey);

    const seenSelectorIds = new Set<string>();
    for (const rawSelector of candidate.selectors) {
      totalSelectors += 1;
      if (totalSelectors > SELECTOR_LIMIT) return invalid();
      if (
        !isRecord(rawSelector) ||
        !validName(rawSelector.selectorId) ||
        !validName(rawSelector.job) ||
        !validName(rawSelector.operation) ||
        !Number.isSafeInteger(rawSelector.minSamples) ||
        (rawSelector.minSamples as number) < 1 ||
        (rawSelector.minSamples as number) > MAX_MIN_SAMPLES
      ) {
        return invalid();
      }
      if (seenSelectorIds.has(rawSelector.selectorId)) return invalid();
      seenSelectorIds.add(rawSelector.selectorId);

      const entry: NormalizedSelectorEntry = {
        ruleset: candidate.ruleset,
        group: candidate.group,
        alert: candidate.alert,
        selectorId: rawSelector.selectorId,
        job: rawSelector.job,
        operation: rawSelector.operation,
        minSamples: rawSelector.minSamples as number,
        lookback: normalizeDuration(rawSelector.lookback),
        evaluationOffset: normalizeDuration(rawSelector.evaluationOffset),
        file: candidate.file,
        line: candidate.line as number,
      };
      const key = selectorKey(entry);
      const list = selectors.get(key);
      if (list) list.push(entry);
      else selectors.set(key, [entry]);
    }
  }

  return { status: 'complete', schedules, selectors };
}

function resolveSchedule(
  schedules: Map<string, NormalizedSchedule[]>,
  job: string,
):
  | { readonly state: 'resolved'; readonly schedule: NormalizedSchedule }
  | {
      readonly state: 'inconclusive';
      readonly reason: 'missing-scrape-schedule' | 'ambiguous-scrape-schedule';
    } {
  const list = schedules.get(job);
  if (!list || list.length === 0) {
    return { state: 'inconclusive', reason: 'missing-scrape-schedule' };
  }
  const first = list[0]!;
  for (let index = 1; index < list.length; index += 1) {
    if (!sameSchedule(first, list[index]!)) {
      return { state: 'inconclusive', reason: 'ambiguous-scrape-schedule' };
    }
  }
  return { state: 'resolved', schedule: first };
}

function resolveSelectorEntries(
  entries: readonly NormalizedSelectorEntry[],
):
  | { readonly state: 'resolved'; readonly entry: NormalizedSelectorEntry }
  | { readonly state: 'inconclusive'; readonly reason: 'ambiguous-rule-declaration' } {
  const first = entries[0]!;
  for (let index = 1; index < entries.length; index += 1) {
    if (!sameSelectorSpec(first, entries[index]!)) {
      return { state: 'inconclusive', reason: 'ambiguous-rule-declaration' };
    }
  }
  return { state: 'resolved', entry: first };
}

function sortedLocations(
  entries: readonly NormalizedSelectorEntry[],
): PrometheusAlertLookbackLocation[] {
  return entries.map(({ file, line }) => ({ file, line })).sort(compareLocation);
}

function evaluateSelector(
  entry: NormalizedSelectorEntry,
  schedules: Map<string, NormalizedSchedule[]>,
): SelectorEvaluation {
  const resolvedSchedule = resolveSchedule(schedules, entry.job);
  if (resolvedSchedule.state === 'inconclusive') {
    return { kind: 'inconclusive', reason: resolvedSchedule.reason };
  }

  const { interval, alignment } = resolvedSchedule.schedule;
  if (interval.status === 'unknown') {
    return { kind: 'inconclusive', reason: 'unknown-scrape-interval' };
  }
  if (entry.lookback.status === 'unknown') {
    return { kind: 'inconclusive', reason: 'unknown-lookback' };
  }

  const intervalMs = interval.durationMs;
  const lookbackMs = entry.lookback.durationMs;
  const minSamples = BigInt(entry.minSamples);

  const minPossible = lookbackMs / intervalMs;
  const maxPossible = (lookbackMs + intervalMs - 1n) / intervalMs;

  let exactSamples: bigint | undefined;
  if (alignment.status === 'fixed' && entry.evaluationOffset.status === 'fixed') {
    const phase = entry.evaluationOffset.durationMs - alignment.durationMs;
    exactSamples = floorDiv(phase, intervalMs) - floorDiv(phase - lookbackMs, intervalMs);
  }

  const counts: PrometheusAlertLookbackWindowCount = {
    lookbackMs: Number(lookbackMs),
    intervalMs: Number(intervalMs),
    minPossibleSamples: Number(minPossible),
    maxPossibleSamples: Number(maxPossible),
    ...(exactSamples === undefined ? {} : { exactSamples: Number(exactSamples) }),
  };

  if (maxPossible < minSamples) {
    return { kind: 'impossible', meetsMinimum: false, counts };
  }
  if (minPossible >= minSamples) {
    return { kind: 'sufficient', meetsMinimum: true, counts };
  }

  if (alignment.status === 'unknown') {
    return { kind: 'inconclusive', reason: 'unknown-alignment' };
  }
  if (entry.evaluationOffset.status === 'unknown') {
    return { kind: 'inconclusive', reason: 'unknown-evaluation-offset' };
  }

  return {
    kind: 'alignment_dependent',
    meetsMinimum: exactSamples! >= minSamples,
    counts,
  };
}

function classifyTrigger(
  previous: PrometheusAlertLookbackWindowCount | undefined,
  current: PrometheusAlertLookbackWindowCount,
): PrometheusAlertLookbackTrigger {
  if (!previous) return 'unchanged';
  const intervalIncreased = current.intervalMs > previous.intervalMs;
  const lookbackShortened = current.lookbackMs < previous.lookbackMs;
  if (intervalIncreased && lookbackShortened) return 'both';
  if (intervalIncreased) return 'scrape-interval-increased';
  if (lookbackShortened) return 'lookback-shortened';
  return 'unchanged';
}

/**
 * Analyzes explicit alert range selectors across complete base and head snapshots against
 * normalized scrape schedules. Separates mathematically impossible windows from
 * alignment-dependent windows and reports unknown or ambiguous observations as unresolved.
 */
export function analyzePrometheusAlertLookbackSamples(input: {
  readonly base: PrometheusAlertLookbackInventory;
  readonly head: PrometheusAlertLookbackInventory;
}): PrometheusAlertLookbackResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      impossible: [],
      alignmentDependent: [],
      unresolved: [],
    };
  }

  const impossible: PrometheusAlertLookbackFinding[] = [];
  const alignmentDependent: PrometheusAlertLookbackFinding[] = [];
  const unresolved: PrometheusAlertLookbackUnresolved[] = [];

  for (const [key, headEntries] of head.selectors) {
    const baseEntries = base.selectors.get(key) ?? [];
    const first = headEntries[0]!;
    const headResolved = resolveSelectorEntries(headEntries);

    if (headResolved.state === 'inconclusive') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.alert,
        selectorId: first.selectorId,
        job: first.job,
        operation: first.operation,
        minSamples: first.minSamples,
        reason: headResolved.reason,
        previousLocations: sortedLocations(baseEntries),
        currentLocations: sortedLocations(headEntries),
      });
      continue;
    }

    const headEvaluation = evaluateSelector(headResolved.entry, head.schedules);
    if (headEvaluation.kind === 'inconclusive') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.alert,
        selectorId: first.selectorId,
        job: first.job,
        operation: first.operation,
        minSamples: first.minSamples,
        reason: headEvaluation.reason,
        previousLocations: sortedLocations(baseEntries),
        currentLocations: sortedLocations(headEntries),
      });
      continue;
    }

    if (headEvaluation.kind === 'sufficient') continue;

    let previousCounts: PrometheusAlertLookbackWindowCount | undefined;
    if (baseEntries.length > 0) {
      const baseResolved = resolveSelectorEntries(baseEntries);
      if (baseResolved.state === 'resolved') {
        const baseEvaluation = evaluateSelector(baseResolved.entry, base.schedules);
        if (baseEvaluation.kind !== 'inconclusive') {
          previousCounts = baseEvaluation.counts;
        }
      }
    }

    const finding: PrometheusAlertLookbackFinding = {
      ruleset: first.ruleset,
      group: first.group,
      alert: first.alert,
      selectorId: first.selectorId,
      job: first.job,
      operation: first.operation,
      minSamples: first.minSamples,
      classification: headEvaluation.kind,
      meetsMinimum: headEvaluation.meetsMinimum,
      trigger: classifyTrigger(previousCounts, headEvaluation.counts),
      ...(previousCounts === undefined ? {} : { previous: previousCounts }),
      current: headEvaluation.counts,
      previousLocations: sortedLocations(baseEntries),
      currentLocations: sortedLocations(headEntries),
      alertFired: 'not_evaluated',
      policyDecision: 'not_evaluated',
    };

    if (headEvaluation.kind === 'impossible') {
      impossible.push(finding);
    } else {
      alignmentDependent.push(finding);
    }
  }

  impossible.sort(compareIdentity);
  alignmentDependent.sort(compareIdentity);
  unresolved.sort(compareIdentity);

  return {
    validatorVersion: PROMETHEUS_ALERT_LOOKBACK_SAMPLES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'analyzed',
    impossible,
    alignmentDependent,
    unresolved,
  };
}
