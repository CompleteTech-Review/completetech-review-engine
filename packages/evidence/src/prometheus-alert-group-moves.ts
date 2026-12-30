/** Compares caller-normalized alert inventories for moves to slower evaluation groups. */
export const PROMETHEUS_ALERT_GROUP_MOVES_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 256;
const LABEL_VALUE_LIMIT = 2_048;
const LABEL_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;

export interface PrometheusAlertGroupMoveRule {
  readonly ruleset: string;
  readonly group: string;
  readonly name: string;
  readonly labels?: Readonly<Record<string, string>>;
  /** Caller-resolved effective interval for the group, in seconds. */
  readonly effectiveIntervalSeconds?: number;
  /** Caller supplied provenance, such as `group`, `rule` or `default`. */
  readonly intervalSource?: string;
  readonly file: string;
  readonly line: number;
}

export type PrometheusAlertGroupMoveInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusAlertGroupMoveRule[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusAlertGroupMove {
  readonly ruleset: string;
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly previous: {
    readonly group: string;
    readonly intervalSeconds: number;
    readonly intervalSource: string;
    readonly file: string;
    readonly line: number;
  };
  readonly current: {
    readonly group: string;
    readonly intervalSeconds: number;
    readonly intervalSource: string;
    readonly file: string;
    readonly line: number;
  };
  readonly evidenceLevel: 'static_tool';
}

export type PrometheusAlertGroupMovesResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_GROUP_MOVES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly moves: readonly PrometheusAlertGroupMove[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_GROUP_MOVES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('before' | 'after')[];
      readonly moves: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
    value.length <= 1_024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeLabels(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!isRecord(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  const keys = Object.keys(value).sort(compareStrings);
  if (keys.length > LABEL_LIMIT) return invalid();
  const labels: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (!LABEL_KEY_PATTERN.test(key)) return invalid();
    const labelValue = value[key];
    if (typeof labelValue !== 'string' || labelValue.length > LABEL_VALUE_LIMIT) return invalid();
    labels[key] = labelValue;
  }
  return labels;
}

interface NormalizedRule extends PrometheusAlertGroupMoveRule {
  readonly labels: Readonly<Record<string, string>>;
}
type NormalizedInventory =
  | { readonly status: 'complete'; readonly rules: readonly NormalizedRule[] }
  | { readonly status: 'omitted' | 'parse_failed' };

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const identities = new Set<string>();
  const rules: NormalizedRule[] = [];
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.name) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    )
      return invalid();

    const labels = normalizeLabels(candidate.labels);
    const identity = JSON.stringify([candidate.ruleset, candidate.group, candidate.name, labels]);
    if (identities.has(identity)) return invalid();
    identities.add(identity);
    const interval = candidate.effectiveIntervalSeconds;
    const source = candidate.intervalSource;
    if (
      interval !== undefined &&
      (typeof interval !== 'number' || !Number.isFinite(interval) || interval <= 0)
    )
      return invalid();
    if (
      source !== undefined &&
      (typeof source !== 'string' || source.length < 1 || source.length > 128)
    )
      return invalid();
    if ((interval === undefined) !== (source === undefined)) return invalid();
    rules.push({
      ruleset: candidate.ruleset,
      group: candidate.group,
      name: candidate.name,
      labels,
      ...(interval === undefined ? {} : { effectiveIntervalSeconds: interval }),
      ...(source === undefined ? {} : { intervalSource: source }),
      file: candidate.file,
      line: candidate.line as number,
    });
  }
  return { status: 'complete', rules };
}

function associationKey(rule: NormalizedRule): string {
  return JSON.stringify([rule.ruleset, rule.name, rule.labels]);
}

/** Reports unique cross-group alert moves only when the resolved cadence becomes slower. */
export function comparePrometheusAlertGroupMoves(input: {
  readonly before: PrometheusAlertGroupMoveInventory;
  readonly after: PrometheusAlertGroupMoveInventory;
}): PrometheusAlertGroupMovesResult {
  if (!isRecord(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  if (before.status !== 'complete' || after.status !== 'complete') {
    const unavailable: ('before' | 'after')[] = [];
    if (before.status !== 'complete') unavailable.push('before');
    if (after.status !== 'complete') unavailable.push('after');
    return {
      validatorVersion: PROMETHEUS_ALERT_GROUP_MOVES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      moves: [],
    };
  }

  const groupByAssociation = (rules: readonly NormalizedRule[]) => {
    const grouped = new Map<string, NormalizedRule[]>();
    for (const rule of rules) {
      const key = associationKey(rule);
      const candidates = grouped.get(key);
      if (candidates) candidates.push(rule);
      else grouped.set(key, [rule]);
    }
    return grouped;
  };
  const previous = groupByAssociation(before.rules);
  const current = groupByAssociation(after.rules);
  const moves: PrometheusAlertGroupMove[] = [];
  for (const [key, previousCandidates] of previous) {
    const currentCandidates = current.get(key);
    if (previousCandidates.length !== 1 || currentCandidates?.length !== 1) continue;
    const oldRule = previousCandidates[0]!;
    const newRule = currentCandidates[0]!;
    if (
      oldRule.group === newRule.group ||
      oldRule.effectiveIntervalSeconds === undefined ||
      newRule.effectiveIntervalSeconds === undefined ||
      oldRule.intervalSource === undefined ||
      newRule.intervalSource === undefined ||
      newRule.effectiveIntervalSeconds <= oldRule.effectiveIntervalSeconds
    )
      continue;
    moves.push({
      ruleset: oldRule.ruleset,
      alert: oldRule.name,
      labels: oldRule.labels,
      previous: {
        group: oldRule.group,
        intervalSeconds: oldRule.effectiveIntervalSeconds,
        intervalSource: oldRule.intervalSource,
        file: oldRule.file,
        line: oldRule.line,
      },
      current: {
        group: newRule.group,
        intervalSeconds: newRule.effectiveIntervalSeconds,
        intervalSource: newRule.intervalSource,
        file: newRule.file,
        line: newRule.line,
      },
      evidenceLevel: 'static_tool',
    });
  }
  moves.sort(
    (a, b) =>
      compareStrings(a.ruleset, b.ruleset) ||
      compareStrings(a.alert, b.alert) ||
      compareStrings(JSON.stringify(a.labels), JSON.stringify(b.labels)),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_GROUP_MOVES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    moves,
  };
}
