/**
 * Compares configured Prometheus recording-rule evaluation intervals against explicit lookback
 * windows of directly dependent rule queries using caller-normalized inventories and resolved
 * dependencies. No PromQL parsing, promtool execution, or missed-evaluation claim is performed.
 */
export const PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION = '1.0.0';

const PRODUCER_LIMIT = 10_000;
const CONSUMER_LIMIT = 10_000;
const DEPENDENCY_LIMIT = 10_000;
const MAX_DURATION_LENGTH = 64;
const MAX_DURATION_MS = BigInt(Number.MAX_SAFE_INTEGER);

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

export type PrometheusFreshnessDurationObservation =
  | { readonly status: 'fixed'; readonly duration: string }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

export type PrometheusFreshnessGlobalInterval =
  { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };

export interface PrometheusFreshnessSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusProducerIdentity {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
}

export interface PrometheusConsumerIdentity {
  readonly ruleset: string;
  readonly group: string;
  readonly rule: string;
  readonly queryId: string;
}

export interface PrometheusRecordingProducerDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
  readonly file: string;
  readonly line: number;
  readonly interval?: PrometheusFreshnessDurationObservation;
  readonly effectiveInterval?: PrometheusFreshnessDurationObservation;
}

export interface PrometheusRecordingConsumerDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly rule: string;
  readonly queryId: string;
  readonly file: string;
  readonly line: number;
  readonly lookbackWindow?: PrometheusFreshnessDurationObservation;
}

export interface PrometheusRecordingDependency {
  readonly producer: PrometheusProducerIdentity;
  readonly consumer: PrometheusConsumerIdentity;
}

export type PrometheusRecordingFreshnessInventory =
  | {
      readonly status: 'complete';
      readonly globalDefaultInterval?: PrometheusFreshnessGlobalInterval;
      readonly producers: readonly PrometheusRecordingProducerDeclaration[];
      readonly consumers: readonly PrometheusRecordingConsumerDeclaration[];
      readonly dependencies: readonly PrometheusRecordingDependency[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export type PrometheusFreshnessPreviousStatus =
  'within_window' | 'boundary_equal' | 'gap' | 'new_dependency' | 'inconclusive';

export interface PrometheusRecordingFreshnessGap {
  readonly producer: PrometheusProducerIdentity;
  readonly consumer: PrometheusConsumerIdentity;
  readonly producerLocation: PrometheusFreshnessSourceLocation;
  readonly consumerLocation: PrometheusFreshnessSourceLocation;
  readonly producerInterval: string;
  readonly producerIntervalMs: number;
  readonly consumerWindow: string;
  readonly consumerWindowMs: number;
  readonly excessMs: number;
  readonly previousStatus: 'within_window' | 'boundary_equal' | 'new_dependency';
  readonly riskKind: 'static_configuration_risk';
}

export interface PrometheusRecordingFreshnessBoundaryEqual {
  readonly producer: PrometheusProducerIdentity;
  readonly consumer: PrometheusConsumerIdentity;
  readonly producerLocation: PrometheusFreshnessSourceLocation;
  readonly consumerLocation: PrometheusFreshnessSourceLocation;
  readonly producerInterval: string;
  readonly producerIntervalMs: number;
  readonly consumerWindow: string;
  readonly consumerWindowMs: number;
  readonly previousStatus: PrometheusFreshnessPreviousStatus;
}

export type PrometheusFreshnessInconclusiveReason =
  | 'missing-producer'
  | 'ambiguous-producer'
  | 'unknown-producer-interval'
  | 'missing-consumer'
  | 'ambiguous-consumer'
  | 'unknown-consumer-window'
  | 'inconclusive-baseline';

export interface PrometheusRecordingFreshnessInconclusive {
  readonly producer: PrometheusProducerIdentity;
  readonly consumer: PrometheusConsumerIdentity;
  readonly reason: PrometheusFreshnessInconclusiveReason;
  readonly producerLocations: readonly PrometheusFreshnessSourceLocation[];
  readonly consumerLocations: readonly PrometheusFreshnessSourceLocation[];
  readonly producerInterval: string | null;
  readonly producerIntervalMs: number | null;
  readonly consumerWindow: string | null;
  readonly consumerWindowMs: number | null;
}

export type PrometheusRecordingFreshnessFitResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly findingNature: 'static_configuration_risk';
      readonly status: 'compared';
      readonly introducedGaps: readonly PrometheusRecordingFreshnessGap[];
      readonly boundaryEqual: readonly PrometheusRecordingFreshnessBoundaryEqual[];
      readonly inconclusive: readonly PrometheusRecordingFreshnessInconclusive[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly findingNature: 'static_configuration_risk';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly introducedGaps: readonly [];
      readonly boundaryEqual: readonly [];
      readonly inconclusive: readonly [];
    };

type NormalizedDuration =
  | { readonly status: 'fixed'; readonly duration: string; readonly durationMs: number }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

interface NormalizedProducer {
  readonly identity: PrometheusProducerIdentity;
  readonly location: PrometheusFreshnessSourceLocation;
  readonly resolvedInterval:
    | { readonly status: 'fixed'; readonly duration: string; readonly durationMs: number }
    | { readonly status: 'unknown' };
}

interface NormalizedConsumer {
  readonly identity: PrometheusConsumerIdentity;
  readonly location: PrometheusFreshnessSourceLocation;
  readonly resolvedWindow:
    | { readonly status: 'fixed'; readonly duration: string; readonly durationMs: number }
    | { readonly status: 'unknown' };
}

interface NormalizedCompleteInventory {
  readonly status: 'complete';
  readonly producersByKey: ReadonlyMap<string, readonly NormalizedProducer[]>;
  readonly consumersByKey: ReadonlyMap<string, readonly NormalizedConsumer[]>;
  readonly dependencies: readonly PrometheusRecordingDependency[];
}

type NormalizedInventory =
  | NormalizedCompleteInventory
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

type EvaluatedDependency =
  | {
      readonly status: 'gap';
      readonly producerLocation: PrometheusFreshnessSourceLocation;
      readonly consumerLocation: PrometheusFreshnessSourceLocation;
      readonly producerInterval: string;
      readonly producerIntervalMs: number;
      readonly consumerWindow: string;
      readonly consumerWindowMs: number;
    }
  | {
      readonly status: 'boundary_equal';
      readonly producerLocation: PrometheusFreshnessSourceLocation;
      readonly consumerLocation: PrometheusFreshnessSourceLocation;
      readonly producerInterval: string;
      readonly producerIntervalMs: number;
      readonly consumerWindow: string;
      readonly consumerWindowMs: number;
    }
  | { readonly status: 'within_window' }
  | {
      readonly status: 'inconclusive';
      readonly reason: Exclude<PrometheusFreshnessInconclusiveReason, 'inconclusive-baseline'>;
      readonly producerLocations: readonly PrometheusFreshnessSourceLocation[];
      readonly consumerLocations: readonly PrometheusFreshnessSourceLocation[];
      readonly producerInterval: string | null;
      readonly producerIntervalMs: number | null;
      readonly consumerWindow: string | null;
      readonly consumerWindowMs: number | null;
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareLocation(
  a: PrometheusFreshnessSourceLocation,
  b: PrometheusFreshnessSourceLocation,
): number {
  return compareText(a.file, b.file) || a.line - b.line;
}

function compareDependency(
  a: {
    readonly producer: PrometheusProducerIdentity;
    readonly consumer: PrometheusConsumerIdentity;
  },
  b: {
    readonly producer: PrometheusProducerIdentity;
    readonly consumer: PrometheusConsumerIdentity;
  },
): number {
  return (
    compareText(a.producer.ruleset, b.producer.ruleset) ||
    compareText(a.producer.group, b.producer.group) ||
    compareText(a.producer.series, b.producer.series) ||
    compareText(a.consumer.ruleset, b.consumer.ruleset) ||
    compareText(a.consumer.group, b.consumer.group) ||
    compareText(a.consumer.rule, b.consumer.rule) ||
    compareText(a.consumer.queryId, b.consumer.queryId)
  );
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseFixedDurationMs(raw: unknown): { duration: string; durationMs: number } {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_DURATION_LENGTH) {
    return invalid();
  }
  if (raw === '0') return { duration: '0', durationMs: 0 };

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
  return { duration: raw, durationMs: Number(totalMs) };
}

function normalizeObservation(value: unknown): NormalizedDuration {
  if (value === undefined) return { status: 'unknown' };
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted') return { status: 'omitted' };
  if (value.status === 'unknown') return { status: 'unknown' };
  if (value.status === 'fixed') {
    const parsed = parseFixedDurationMs(value.duration);
    return { status: 'fixed', duration: parsed.duration, durationMs: parsed.durationMs };
  }
  return invalid();
}

function normalizeGlobalInterval(
  value: unknown,
):
  { readonly status: 'fixed'; readonly duration: string; readonly durationMs: number } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return invalid();
  if (value.status === 'unknown') return undefined;
  if (value.status === 'fixed') {
    const parsed = parseFixedDurationMs(value.duration);
    return { status: 'fixed', duration: parsed.duration, durationMs: parsed.durationMs };
  }
  return invalid();
}

function producerKey(identity: PrometheusProducerIdentity): string {
  return JSON.stringify([identity.ruleset, identity.group, identity.series]);
}

function consumerKey(identity: PrometheusConsumerIdentity): string {
  return JSON.stringify([identity.ruleset, identity.group, identity.rule, identity.queryId]);
}

function dependencyKey(dependency: PrometheusRecordingDependency): string {
  return JSON.stringify([
    dependency.producer.ruleset,
    dependency.producer.group,
    dependency.producer.series,
    dependency.consumer.ruleset,
    dependency.consumer.group,
    dependency.consumer.rule,
    dependency.consumer.queryId,
  ]);
}

function resolveProducerInterval(
  interval: NormalizedDuration,
  effectiveInterval: NormalizedDuration | undefined,
  globalDefault:
    | { readonly status: 'fixed'; readonly duration: string; readonly durationMs: number }
    | undefined,
): NormalizedProducer['resolvedInterval'] {
  if (interval.status === 'fixed') return interval;
  if (interval.status === 'omitted') {
    if (effectiveInterval?.status === 'fixed') return effectiveInterval;
    if (effectiveInterval?.status === 'unknown') return { status: 'unknown' };
    if (globalDefault) return globalDefault;
  }
  return { status: 'unknown' };
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.producers) ||
    value.producers.length > PRODUCER_LIMIT ||
    !Array.isArray(value.consumers) ||
    value.consumers.length > CONSUMER_LIMIT ||
    !Array.isArray(value.dependencies) ||
    value.dependencies.length > DEPENDENCY_LIMIT
  ) {
    return invalid();
  }

  const globalDefault = normalizeGlobalInterval(value.globalDefaultInterval);

  const producerRecords = new Set<string>();
  const producersByKey = new Map<string, NormalizedProducer[]>();
  for (const candidate of value.producers) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.series) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    ) {
      return invalid();
    }
    const interval = normalizeObservation(candidate.interval);
    const effectiveInterval =
      candidate.effectiveInterval === undefined
        ? undefined
        : normalizeObservation(candidate.effectiveInterval);
    const identity: PrometheusProducerIdentity = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      series: candidate.series,
    };
    const location: PrometheusFreshnessSourceLocation = {
      file: candidate.file,
      line: candidate.line as number,
    };
    const recordKey = JSON.stringify([
      identity.ruleset,
      identity.group,
      identity.series,
      location.file,
      location.line,
    ]);
    if (producerRecords.has(recordKey)) return invalid();
    producerRecords.add(recordKey);

    const key = producerKey(identity);
    const list = producersByKey.get(key) ?? [];
    list.push({
      identity,
      location,
      resolvedInterval: resolveProducerInterval(interval, effectiveInterval, globalDefault),
    });
    producersByKey.set(key, list);
  }

  const consumerRecords = new Set<string>();
  const consumersByKey = new Map<string, NormalizedConsumer[]>();
  for (const candidate of value.consumers) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.rule) ||
      !validName(candidate.queryId) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    ) {
      return invalid();
    }
    const lookback = normalizeObservation(candidate.lookbackWindow);
    const identity: PrometheusConsumerIdentity = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      rule: candidate.rule,
      queryId: candidate.queryId,
    };
    const location: PrometheusFreshnessSourceLocation = {
      file: candidate.file,
      line: candidate.line as number,
    };
    const recordKey = JSON.stringify([
      identity.ruleset,
      identity.group,
      identity.rule,
      identity.queryId,
      location.file,
      location.line,
    ]);
    if (consumerRecords.has(recordKey)) return invalid();
    consumerRecords.add(recordKey);

    const key = consumerKey(identity);
    const list = consumersByKey.get(key) ?? [];
    list.push({
      identity,
      location,
      resolvedWindow: lookback.status === 'fixed' ? lookback : { status: 'unknown' },
    });
    consumersByKey.set(key, list);
  }

  const dependencyRecords = new Set<string>();
  const dependencies: PrometheusRecordingDependency[] = [];
  for (const candidate of value.dependencies) {
    if (
      !isRecord(candidate) ||
      !isRecord(candidate.producer) ||
      !isRecord(candidate.consumer) ||
      !validName(candidate.producer.ruleset) ||
      !validName(candidate.producer.group) ||
      !validName(candidate.producer.series) ||
      !validName(candidate.consumer.ruleset) ||
      !validName(candidate.consumer.group) ||
      !validName(candidate.consumer.rule) ||
      !validName(candidate.consumer.queryId)
    ) {
      return invalid();
    }
    const dependency: PrometheusRecordingDependency = {
      producer: {
        ruleset: candidate.producer.ruleset,
        group: candidate.producer.group,
        series: candidate.producer.series,
      },
      consumer: {
        ruleset: candidate.consumer.ruleset,
        group: candidate.consumer.group,
        rule: candidate.consumer.rule,
        queryId: candidate.consumer.queryId,
      },
    };
    const key = dependencyKey(dependency);
    if (dependencyRecords.has(key)) return invalid();
    dependencyRecords.add(key);
    dependencies.push(dependency);
  }

  return { status: 'complete', producersByKey, consumersByKey, dependencies };
}

function sortedLocations(
  items: readonly { readonly location: PrometheusFreshnessSourceLocation }[],
): PrometheusFreshnessSourceLocation[] {
  return items.map((item) => item.location).sort(compareLocation);
}

function evaluateDependency(
  inventory: NormalizedCompleteInventory,
  dependency: PrometheusRecordingDependency,
): EvaluatedDependency {
  const producers = inventory.producersByKey.get(producerKey(dependency.producer)) ?? [];
  const consumers = inventory.consumersByKey.get(consumerKey(dependency.consumer)) ?? [];
  const producerLocations = sortedLocations(producers);
  const consumerLocations = sortedLocations(consumers);

  const singleProducer = producers.length === 1 ? producers[0]! : undefined;
  const singleConsumer = consumers.length === 1 ? consumers[0]! : undefined;

  const producerInterval =
    singleProducer?.resolvedInterval.status === 'fixed'
      ? singleProducer.resolvedInterval.duration
      : null;
  const producerIntervalMs =
    singleProducer?.resolvedInterval.status === 'fixed'
      ? singleProducer.resolvedInterval.durationMs
      : null;
  const consumerWindow =
    singleConsumer?.resolvedWindow.status === 'fixed'
      ? singleConsumer.resolvedWindow.duration
      : null;
  const consumerWindowMs =
    singleConsumer?.resolvedWindow.status === 'fixed'
      ? singleConsumer.resolvedWindow.durationMs
      : null;

  if (producers.length === 0) {
    return {
      status: 'inconclusive',
      reason: 'missing-producer',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }
  if (producers.length > 1) {
    return {
      status: 'inconclusive',
      reason: 'ambiguous-producer',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }
  if (consumers.length === 0) {
    return {
      status: 'inconclusive',
      reason: 'missing-consumer',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }
  if (consumers.length > 1) {
    return {
      status: 'inconclusive',
      reason: 'ambiguous-consumer',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }
  if (singleProducer!.resolvedInterval.status !== 'fixed') {
    return {
      status: 'inconclusive',
      reason: 'unknown-producer-interval',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }
  if (singleConsumer!.resolvedWindow.status !== 'fixed') {
    return {
      status: 'inconclusive',
      reason: 'unknown-consumer-window',
      producerLocations,
      consumerLocations,
      producerInterval,
      producerIntervalMs,
      consumerWindow,
      consumerWindowMs,
    };
  }

  if (producerIntervalMs! > consumerWindowMs!) {
    return {
      status: 'gap',
      producerLocation: singleProducer!.location,
      consumerLocation: singleConsumer!.location,
      producerInterval: producerInterval!,
      producerIntervalMs: producerIntervalMs!,
      consumerWindow: consumerWindow!,
      consumerWindowMs: consumerWindowMs!,
    };
  }
  if (producerIntervalMs! === consumerWindowMs!) {
    return {
      status: 'boundary_equal',
      producerLocation: singleProducer!.location,
      consumerLocation: singleConsumer!.location,
      producerInterval: producerInterval!,
      producerIntervalMs: producerIntervalMs!,
      consumerWindow: consumerWindow!,
      consumerWindowMs: consumerWindowMs!,
    };
  }
  return { status: 'within_window' };
}

/**
 * Reports newly introduced static configuration risk where a recording rule's evaluation interval
 * strictly exceeds a directly dependent consumer query's explicit lookback window.
 */
export function comparePrometheusRecordingFreshnessFit(input: {
  readonly base: PrometheusRecordingFreshnessInventory;
  readonly head: PrometheusRecordingFreshnessInventory;
}): PrometheusRecordingFreshnessFitResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION,
      evidenceCeiling: 'static_tool',
      findingNature: 'static_configuration_risk',
      status: 'incomplete',
      unavailable,
      introducedGaps: [],
      boundaryEqual: [],
      inconclusive: [],
    };
  }

  const baseEvaluations = new Map<string, EvaluatedDependency>();
  for (const dependency of base.dependencies) {
    baseEvaluations.set(dependencyKey(dependency), evaluateDependency(base, dependency));
  }

  const introducedGaps: PrometheusRecordingFreshnessGap[] = [];
  const boundaryEqual: PrometheusRecordingFreshnessBoundaryEqual[] = [];
  const inconclusive: PrometheusRecordingFreshnessInconclusive[] = [];

  for (const dependency of head.dependencies) {
    const key = dependencyKey(dependency);
    const current = evaluateDependency(head, dependency);
    const prior = baseEvaluations.get(key);
    const previousStatus: PrometheusFreshnessPreviousStatus = prior
      ? prior.status
      : 'new_dependency';

    if (current.status === 'within_window') {
      continue;
    }
    if (current.status === 'inconclusive') {
      inconclusive.push({
        producer: dependency.producer,
        consumer: dependency.consumer,
        reason: current.reason,
        producerLocations: current.producerLocations,
        consumerLocations: current.consumerLocations,
        producerInterval: current.producerInterval,
        producerIntervalMs: current.producerIntervalMs,
        consumerWindow: current.consumerWindow,
        consumerWindowMs: current.consumerWindowMs,
      });
      continue;
    }
    if (current.status === 'boundary_equal') {
      boundaryEqual.push({
        producer: dependency.producer,
        consumer: dependency.consumer,
        producerLocation: current.producerLocation,
        consumerLocation: current.consumerLocation,
        producerInterval: current.producerInterval,
        producerIntervalMs: current.producerIntervalMs,
        consumerWindow: current.consumerWindow,
        consumerWindowMs: current.consumerWindowMs,
        previousStatus,
      });
      continue;
    }

    if (previousStatus === 'gap') {
      continue;
    }
    if (previousStatus === 'inconclusive') {
      inconclusive.push({
        producer: dependency.producer,
        consumer: dependency.consumer,
        reason: 'inconclusive-baseline',
        producerLocations: [current.producerLocation],
        consumerLocations: [current.consumerLocation],
        producerInterval: current.producerInterval,
        producerIntervalMs: current.producerIntervalMs,
        consumerWindow: current.consumerWindow,
        consumerWindowMs: current.consumerWindowMs,
      });
      continue;
    }
    introducedGaps.push({
      producer: dependency.producer,
      consumer: dependency.consumer,
      producerLocation: current.producerLocation,
      consumerLocation: current.consumerLocation,
      producerInterval: current.producerInterval,
      producerIntervalMs: current.producerIntervalMs,
      consumerWindow: current.consumerWindow,
      consumerWindowMs: current.consumerWindowMs,
      excessMs: current.producerIntervalMs - current.consumerWindowMs,
      previousStatus,
      riskKind: 'static_configuration_risk',
    });
  }

  introducedGaps.sort(compareDependency);
  boundaryEqual.sort(compareDependency);
  inconclusive.sort(compareDependency);

  return {
    validatorVersion: PROMETHEUS_RECORDING_FRESHNESS_FIT_VERSION,
    evidenceCeiling: 'static_tool',
    findingNature: 'static_configuration_risk',
    status: 'compared',
    introducedGaps,
    boundaryEqual,
    inconclusive,
  };
}
