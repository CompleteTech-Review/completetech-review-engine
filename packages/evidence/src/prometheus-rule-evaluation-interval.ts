/** Compares explicit group evaluation intervals on retained Prometheus rules; no parsing or queries. */
export const PROMETHEUS_RULE_EVALUATION_INTERVAL_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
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

export interface PrometheusRuleEvaluationIntervalDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  /** Explicit group interval attached to this rule; undefined means unavailable, not inherited. */
  readonly evaluationInterval?: string | undefined;
  readonly file: string;
  readonly line: number;
}
export type PrometheusRuleEvaluationIntervalInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly PrometheusRuleEvaluationIntervalDeclaration[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };
export interface PrometheusRuleEvaluationIntervalLocation {
  readonly file: string;
  readonly line: number;
}
export interface PrometheusRuleEvaluationIntervalChange {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly previousIntervalMs: number;
  readonly currentIntervalMs: number;
  readonly previousLocations: readonly PrometheusRuleEvaluationIntervalLocation[];
  readonly currentLocations: readonly PrometheusRuleEvaluationIntervalLocation[];
}
export interface PrometheusRuleEvaluationIntervalUnresolved {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly reason: 'incomplete-observation' | 'ambiguous-multiple-declarations';
  readonly previousLocations: readonly PrometheusRuleEvaluationIntervalLocation[];
  readonly currentLocations: readonly PrometheusRuleEvaluationIntervalLocation[];
}
export type PrometheusRuleEvaluationIntervalResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_EVALUATION_INTERVAL_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly changes: readonly PrometheusRuleEvaluationIntervalChange[];
      readonly unresolved: readonly PrometheusRuleEvaluationIntervalUnresolved[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_EVALUATION_INTERVAL_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly changes: readonly [];
      readonly unresolved: readonly [];
    };

type Interval = { readonly status: 'fixed'; readonly ms: number } | { readonly status: 'unknown' };
type Rule = PrometheusRuleEvaluationIntervalDeclaration & { readonly interval: Interval };
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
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
function parseDuration(value: unknown): number {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DURATION_LENGTH)
    return invalid();
  if (value === '0') return 0;
  const match = PROMETHEUS_DURATION.exec(value);
  if (!match) return invalid();
  const [, years, weeks, days, hours, minutes, seconds, millis] = match;
  let total = 0n;
  if (years !== undefined) total += BigInt(years) * UNIT_MS.y;
  if (weeks !== undefined) total += BigInt(weeks) * UNIT_MS.w;
  if (days !== undefined) total += BigInt(days) * UNIT_MS.d;
  if (hours !== undefined) total += BigInt(hours) * UNIT_MS.h;
  if (minutes !== undefined) total += BigInt(minutes) * UNIT_MS.m;
  if (seconds !== undefined) total += BigInt(seconds) * UNIT_MS.s;
  if (millis !== undefined) total += BigInt(millis) * UNIT_MS.ms;
  if (total > MAX_DURATION_MS) return invalid();
  return Number(total);
}
function normalizeInventory(
  value: unknown,
): { status: 'complete'; rules: Rule[] } | { status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();
  const locations = new Set<string>();
  const rules: Rule[] = [];
  for (const item of value.rules) {
    if (
      !isRecord(item) ||
      !validName(item.ruleset) ||
      !validName(item.group) ||
      !validName(item.name) ||
      (item.kind !== 'alert' && item.kind !== 'recording') ||
      !validFile(item.file) ||
      !Number.isSafeInteger(item.line) ||
      (item.line as number) < 1
    )
      return invalid();
    const location = JSON.stringify([
      item.ruleset,
      item.group,
      item.kind,
      item.name,
      item.file,
      item.line,
    ]);
    if (locations.has(location)) return invalid();
    locations.add(location);
    const interval =
      item.evaluationInterval === undefined
        ? { status: 'unknown' as const }
        : { status: 'fixed' as const, ms: parseDuration(item.evaluationInterval) };
    rules.push({
      ruleset: item.ruleset,
      group: item.group,
      kind: item.kind,
      name: item.name,
      file: item.file,
      line: item.line as number,
      ...(item.evaluationInterval === undefined
        ? {}
        : { evaluationInterval: item.evaluationInterval as string }),
      interval,
    });
  }
  return { status: 'complete', rules };
}
function key(rule: Rule): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.kind, rule.name]);
}
function locations(rules: readonly Rule[]): PrometheusRuleEvaluationIntervalLocation[] {
  return rules
    .map(({ file, line }) => ({ file, line }))
    .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}
function summary(
  rules: readonly Rule[],
): { status: 'fixed'; ms: number } | { status: 'unknown' | 'ambiguous' } {
  if (rules.some((rule) => rule.interval.status === 'unknown')) return { status: 'unknown' };
  const values = new Set(
    rules.map((rule) => (rule.interval.status === 'fixed' ? rule.interval.ms : -1)),
  );
  if (values.size !== 1) return { status: 'ambiguous' };
  return { status: 'fixed', ms: rules[0]!.interval.status === 'fixed' ? rules[0]!.interval.ms : 0 };
}
function identity(rule: Rule) {
  return { ruleset: rule.ruleset, group: rule.group, kind: rule.kind, name: rule.name };
}
function compareIdentity(a: ReturnType<typeof identity>, b: ReturnType<typeof identity>): number {
  return (
    compareText(a.ruleset, b.ruleset) ||
    compareText(a.group, b.group) ||
    compareText(a.kind, b.kind) ||
    compareText(a.name, b.name)
  );
}

/** Reports retained rules whose explicit group evaluation interval increased. */
export function comparePrometheusRuleEvaluationInterval(input: {
  readonly base: PrometheusRuleEvaluationIntervalInventory;
  readonly head: PrometheusRuleEvaluationIntervalInventory;
}): PrometheusRuleEvaluationIntervalResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RULE_EVALUATION_INTERVAL_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      changes: [],
      unresolved: [],
    };
  }
  const group = (rules: readonly Rule[]) => {
    const result = new Map<string, Rule[]>();
    for (const rule of rules) {
      const list = result.get(key(rule)) ?? [];
      list.push(rule);
      result.set(key(rule), list);
    }
    return result;
  };
  const before = group(base.rules);
  const after = group(head.rules);
  const changes: PrometheusRuleEvaluationIntervalChange[] = [];
  const unresolved: PrometheusRuleEvaluationIntervalUnresolved[] = [];
  for (const [logicalKey, previous] of before) {
    const current = after.get(logicalKey);
    if (!current) continue;
    const first = previous[0]!;
    const previousLocations = locations(previous);
    const currentLocations = locations(current);
    const oldInterval = summary(previous);
    const newInterval = summary(current);
    const reason =
      oldInterval.status === 'ambiguous' || newInterval.status === 'ambiguous'
        ? 'ambiguous-multiple-declarations'
        : oldInterval.status === 'unknown' || newInterval.status === 'unknown'
          ? 'incomplete-observation'
          : undefined;
    if (reason) {
      unresolved.push({ ...identity(first), reason, previousLocations, currentLocations });
      continue;
    }
    if (oldInterval.status !== 'fixed' || newInterval.status !== 'fixed') continue;
    if (newInterval.ms > oldInterval.ms)
      changes.push({
        ...identity(first),
        previousIntervalMs: oldInterval.ms,
        currentIntervalMs: newInterval.ms,
        previousLocations,
        currentLocations,
      });
  }
  changes.sort(compareIdentity);
  unresolved.sort(compareIdentity);
  return {
    validatorVersion: PROMETHEUS_RULE_EVALUATION_INTERVAL_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    changes,
    unresolved,
  };
}
