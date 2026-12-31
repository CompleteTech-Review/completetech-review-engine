/** Compares caller-normalized Prometheus recording units and metric consumers without parsing PromQL. */
export const PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const UNIT_LIMIT = 10_000;
const REFERENCE_LIMIT = 10_000;

export interface PrometheusRecordingUnitRule {
  readonly source: string;
  readonly group: string;
  readonly metric: string;
  readonly file: string;
  readonly line: number;
}
export interface PrometheusRecordingUnitMetadata {
  readonly source: string;
  readonly metric: string;
  readonly unit: string;
}
export interface PrometheusRecordingUnitConsumerReference {
  readonly consumer: string;
  readonly metric: string;
  readonly expectedUnit: string;
  readonly file: string;
  readonly line: number;
}
type UnavailableInventory = { readonly status: 'omitted' | 'parse_failed' | 'incomplete' };
export type PrometheusRecordingUnitRuleInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusRecordingUnitRule[] }
  | UnavailableInventory;
export type PrometheusRecordingUnitMetadataInventory =
  | { readonly status: 'complete'; readonly units: readonly PrometheusRecordingUnitMetadata[] }
  | UnavailableInventory;
export type PrometheusRecordingUnitConsumerInventory =
  | {
      readonly status: 'complete';
      readonly references: readonly PrometheusRecordingUnitConsumerReference[];
    }
  | UnavailableInventory;
export interface PrometheusRecordingUnitDriftSide {
  readonly rules: PrometheusRecordingUnitRuleInventory;
  readonly units: PrometheusRecordingUnitMetadataInventory;
  readonly consumers: PrometheusRecordingUnitConsumerInventory;
}
export interface PrometheusRecordingUnitDriftFinding {
  readonly source: string;
  readonly metric: string;
  readonly previousUnit: string;
  readonly currentUnit: string;
  readonly producer: {
    readonly previous: readonly PrometheusRecordingUnitLocation[];
    readonly current: readonly PrometheusRecordingUnitLocation[];
  };
  readonly consumer: string;
  readonly consumerLocation: PrometheusRecordingUnitLocation;
  readonly expectedUnit: string;
}
export interface PrometheusRecordingUnitLocation {
  readonly file: string;
  readonly line: number;
  readonly group?: string;
}
export type PrometheusRecordingUnitDriftResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly findings: readonly PrometheusRecordingUnitDriftFinding[];
      readonly ambiguous: readonly {
        readonly source: string;
        readonly metric: string;
        readonly previousUnit: string;
        readonly currentUnit: string;
      }[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly (
        | { readonly side: 'base' | 'head'; readonly input: 'rules' | 'units' | 'consumers' }
        | { readonly side: 'base' | 'head'; readonly input: 'units'; readonly metric: string }
      )[];
      readonly findings: readonly [];
      readonly ambiguous: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
function hasControlChar(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}
function validName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(v) &&
    v.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
  );
}
function validFile(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 1024 &&
    !v.startsWith('/') &&
    !/^[A-Za-z]:/.test(v) &&
    v.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
  );
}
function normalizeList<T>(
  value: unknown,
  key: string,
  limit: number,
  validate: (v: unknown) => v is T,
): T[] | undefined {
  if (!isRecord(value)) return invalid();
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'incomplete'
  )
    return undefined;
  if (value.status !== 'complete' || !Array.isArray(value[key]) || value[key].length > limit)
    return invalid();
  const seen = new Set<string>();
  for (const item of value[key]) {
    if (!validate(item)) return invalid();
    const identity = JSON.stringify(item);
    if (seen.has(identity)) return invalid();
    seen.add(identity);
  }
  return value[key] as T[];
}
const validLine = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
function normalizeSide(side: unknown) {
  if (!isRecord(side)) return invalid();
  const rules = normalizeList(
    side.rules,
    'rules',
    RULE_LIMIT,
    (v): v is PrometheusRecordingUnitRule =>
      isRecord(v) &&
      validName(v.source) &&
      validName(v.group) &&
      validName(v.metric) &&
      validFile(v.file) &&
      validLine(v.line),
  );
  const units = normalizeList(
    side.units,
    'units',
    UNIT_LIMIT,
    (v): v is PrometheusRecordingUnitMetadata =>
      isRecord(v) &&
      validName(v.source) &&
      validName(v.metric) &&
      typeof v.unit === 'string' &&
      v.unit.length > 0 &&
      v.unit.length <= 128 &&
      !hasControlChar(v.unit),
  );
  if (units) {
    const keys = new Set<string>();
    for (const unit of units) {
      const key = JSON.stringify([unit.source, unit.metric]);
      if (keys.has(key)) return invalid();
      keys.add(key);
    }
  }
  const consumers = normalizeList(
    side.consumers,
    'references',
    REFERENCE_LIMIT,
    (v): v is PrometheusRecordingUnitConsumerReference =>
      isRecord(v) &&
      typeof v.consumer === 'string' &&
      v.consumer.length > 0 &&
      v.consumer.length <= 256 &&
      !hasControlChar(v.consumer) &&
      validName(v.metric) &&
      typeof v.expectedUnit === 'string' &&
      v.expectedUnit.length > 0 &&
      v.expectedUnit.length <= 128 &&
      !hasControlChar(v.expectedUnit) &&
      validFile(v.file) &&
      validLine(v.line),
  );
  return { rules, units, consumers };
}
function locs(rules: readonly PrometheusRecordingUnitRule[]): PrometheusRecordingUnitLocation[] {
  return rules
    .map(({ file, line, group }) => ({ file, line, group }))
    .sort((a, b) => cmp(a.file, b.file) || a.line - b.line || cmp(a.group!, b.group!));
}

/** Reports retained recording metric names whose supplied producer unit changed and disagrees with a consumer reference. */
export function comparePrometheusRecordingUnitDrift(input: {
  readonly base: PrometheusRecordingUnitDriftSide;
  readonly head: PrometheusRecordingUnitDriftSide;
}): PrometheusRecordingUnitDriftResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeSide(input.base);
  const head = normalizeSide(input.head);
  const unavailable: (
    | { side: 'base' | 'head'; input: 'rules' | 'units' | 'consumers' }
    | { side: 'base' | 'head'; input: 'units'; metric: string }
  )[] = [];
  for (const [side, value] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!value.rules) unavailable.push({ side, input: 'rules' });
    if (!value.units) unavailable.push({ side, input: 'units' });
    if (!value.consumers) unavailable.push({ side, input: 'consumers' });
  }
  if (unavailable.length)
    return {
      validatorVersion: PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      findings: [],
      ambiguous: [],
    };
  const bRules = base.rules!;
  const hRules = head.rules!;
  const bUnits = base.units!;
  const hUnits = head.units!;
  const hRefs = head.consumers!;
  const priorConsumerKeys = new Set(
    base.consumers!.map((ref) => JSON.stringify([ref.consumer, ref.metric, ref.file, ref.line])),
  );
  const unitMap = (items: readonly PrometheusRecordingUnitMetadata[]) =>
    new Map(items.map((u) => [JSON.stringify([u.source, u.metric]), u.unit]));
  const bu = unitMap(bUnits);
  const hu = unitMap(hUnits);
  const bRuleKeys = new Set(bRules.map((r) => JSON.stringify([r.source, r.metric])));
  const hByKey = new Map<string, PrometheusRecordingUnitRule[]>();
  for (const rule of hRules) {
    const k = JSON.stringify([rule.source, rule.metric]);
    hByKey.set(k, [...(hByKey.get(k) ?? []), rule]);
  }
  const findings: PrometheusRecordingUnitDriftFinding[] = [];
  const ambiguous: { source: string; metric: string; previousUnit: string; currentUnit: string }[] =
    [];
  const changed: {
    source: string;
    metric: string;
    previousUnit: string;
    currentUnit: string;
    before: PrometheusRecordingUnitRule[];
    after: PrometheusRecordingUnitRule[];
  }[] = [];
  for (const [key, after] of hByKey) {
    if (!bRuleKeys.has(key)) continue;
    const priorUnit = bu.get(key);
    const currentUnit = hu.get(key);
    if (priorUnit === undefined || currentUnit === undefined) {
      unavailable.push({
        side: priorUnit === undefined ? 'base' : 'head',
        input: 'units',
        metric: after[0]!.metric,
      });
      continue;
    }
    if (priorUnit === currentUnit) continue;
    const before = bRules.filter((r) => JSON.stringify([r.source, r.metric]) === key);
    changed.push({
      source: after[0]!.source,
      metric: after[0]!.metric,
      previousUnit: priorUnit,
      currentUnit,
      before,
      after,
    });
  }
  if (unavailable.length)
    return {
      validatorVersion: PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      findings: [],
      ambiguous: [],
    };
  for (const drift of changed) {
    if (
      new Set(drift.before.map((r) => r.group)).size !== 1 ||
      new Set(drift.after.map((r) => r.group)).size !== 1
    ) {
      ambiguous.push({
        source: drift.source,
        metric: drift.metric,
        previousUnit: drift.previousUnit,
        currentUnit: drift.currentUnit,
      });
      continue;
    }
    for (const ref of hRefs)
      if (
        priorConsumerKeys.has(JSON.stringify([ref.consumer, ref.metric, ref.file, ref.line])) &&
        ref.metric === drift.metric &&
        hRules.some((r) => r.source === drift.source && r.metric === ref.metric) &&
        ref.expectedUnit !== drift.currentUnit
      ) {
        findings.push({
          source: drift.source,
          metric: drift.metric,
          previousUnit: drift.previousUnit,
          currentUnit: drift.currentUnit,
          producer: { previous: locs(drift.before), current: locs(drift.after) },
          consumer: ref.consumer,
          consumerLocation: { file: ref.file, line: ref.line },
          expectedUnit: ref.expectedUnit,
        });
      }
  }
  findings.sort(
    (a, b) =>
      cmp(a.source, b.source) ||
      cmp(a.metric, b.metric) ||
      cmp(a.consumer, b.consumer) ||
      cmp(a.consumerLocation.file, b.consumerLocation.file) ||
      a.consumerLocation.line - b.consumerLocation.line,
  );
  ambiguous.sort((a, b) => cmp(a.source, b.source) || cmp(a.metric, b.metric));
  return {
    validatorVersion: PROMETHEUS_RECORDING_UNIT_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    findings,
    ambiguous,
  };
}
