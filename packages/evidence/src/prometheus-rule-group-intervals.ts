/** Compares caller-normalized complete Prometheus rule groups for increased evaluation intervals. */
export const PROMETHEUS_RULE_GROUP_INTERVALS_VERSION = '1.0.0';

const GROUP_LIMIT = 2_000;
const RULE_LIMIT = 10_000;
const MAX_OBSERVATIONS = 500;
const MAX_ID_LENGTH = 512;
const MAX_FILE_LENGTH = 1_024;
const MAX_DURATION_LENGTH = 64;

const DURATION_PATTERN =
  /^(?:([0-9]+)y)?(?:([0-9]+)w)?(?:([0-9]+)d)?(?:([0-9]+)h)?(?:([0-9]+)m)?(?:([0-9]+)s)?(?:([0-9]+)ms)?$/;

const UNIT_MS = [
  31_536_000_000n, // y (365d, matches Prometheus model.ParseDuration)
  604_800_000n, // w
  86_400_000n, // d
  3_600_000n, // h
  60_000n, // m
  1_000n, // s
  1n, // ms
] as const;

const MAX_SAFE_MS = BigInt(Number.MAX_SAFE_INTEGER);

export type PrometheusIntervalSource = 'group' | 'default';

export interface PrometheusRuleIdentifier {
  readonly kind: 'alert' | 'recording';
  readonly name: string;
}

export interface PrometheusRuleGroup {
  readonly file: string;
  readonly name: string;
  readonly interval?: string;
  readonly rules: readonly PrometheusRuleIdentifier[];
}

export type PrometheusRuleGroupSnapshot =
  | {
      readonly status: 'complete';
      readonly defaultInterval?: string;
      readonly groups: readonly PrometheusRuleGroup[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusEffectiveInterval {
  readonly raw: string;
  readonly ms: number;
  readonly source: PrometheusIntervalSource;
}

export interface PrometheusRuleIntervalObservation {
  readonly evidenceLevel: 'static_tool';
  readonly kind: 'evaluation_interval_increased';
  readonly file: string;
  readonly group: string;
  readonly previous: PrometheusEffectiveInterval;
  readonly current: PrometheusEffectiveInterval;
  readonly rules: readonly PrometheusRuleIdentifier[];
}

export interface PrometheusMissingDefault {
  readonly side: 'base' | 'head';
  readonly file: string;
  readonly group: string;
}

export type PrometheusRuleGroupIntervalsResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_GROUP_INTERVALS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly observations: readonly PrometheusRuleIntervalObservation[];
      readonly truncated: boolean;
      readonly totalIncreasedGroups: number;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_GROUP_INTERVALS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly missingDefaults: readonly PrometheusMissingDefault[];
      readonly observations: readonly [];
      readonly truncated: false;
      readonly totalIncreasedGroups: 0;
    };

interface NormalizedGroup {
  readonly file: string;
  readonly name: string;
  readonly effective: PrometheusEffectiveInterval | null;
  readonly rules: ReadonlyMap<string, PrometheusRuleIdentifier>;
}

type NormalizedSnapshot =
  | { readonly status: 'complete'; readonly groups: ReadonlyMap<string, NormalizedGroup> }
  | { readonly status: 'omitted' | 'parse_failed' };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_FILE_LENGTH &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function parseDurationMs(value: unknown): { readonly raw: string; readonly ms: number } {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DURATION_LENGTH) {
    return invalid();
  }
  const match = DURATION_PATTERN.exec(value);
  if (!match) return invalid();
  let total = 0n;
  for (let i = 0; i < UNIT_MS.length; i++) {
    const part = match[i + 1];
    if (part !== undefined) {
      total += BigInt(part) * UNIT_MS[i]!;
    }
  }
  if (total <= 0n || total > MAX_SAFE_MS) return invalid();
  return { raw: value, ms: Number(total) };
}

function groupKey(file: string, name: string): string {
  return JSON.stringify([file, name]);
}

function ruleKey(rule: PrometheusRuleIdentifier): string {
  return JSON.stringify([rule.kind, rule.name]);
}

function normalizeSnapshot(
  value: unknown,
  side: 'base' | 'head',
  missingDefaults: PrometheusMissingDefault[],
): NormalizedSnapshot {
  if (!isPlainRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.groups) ||
    value.groups.length > GROUP_LIMIT
  ) {
    return invalid();
  }

  const defaultInterval =
    value.defaultInterval === undefined ? null : parseDurationMs(value.defaultInterval);

  const groups = new Map<string, NormalizedGroup>();
  let totalRules = 0;

  for (const candidate of value.groups) {
    if (
      !isPlainRecord(candidate) ||
      !validFile(candidate.file) ||
      !validName(candidate.name) ||
      !Array.isArray(candidate.rules)
    ) {
      return invalid();
    }

    const gKey = groupKey(candidate.file, candidate.name);
    if (groups.has(gKey)) return invalid();

    let effective: PrometheusEffectiveInterval | null;
    if (candidate.interval !== undefined) {
      const parsed = parseDurationMs(candidate.interval);
      effective = { raw: parsed.raw, ms: parsed.ms, source: 'group' };
    } else if (defaultInterval !== null) {
      effective = { raw: defaultInterval.raw, ms: defaultInterval.ms, source: 'default' };
    } else {
      effective = null;
      missingDefaults.push({ side, file: candidate.file, group: candidate.name });
    }

    totalRules += candidate.rules.length;
    if (totalRules > RULE_LIMIT) return invalid();

    const rules = new Map<string, PrometheusRuleIdentifier>();
    for (const ruleCandidate of candidate.rules) {
      if (
        !isPlainRecord(ruleCandidate) ||
        (ruleCandidate.kind !== 'alert' && ruleCandidate.kind !== 'recording') ||
        !validName(ruleCandidate.name)
      ) {
        return invalid();
      }
      const rule: PrometheusRuleIdentifier = {
        kind: ruleCandidate.kind,
        name: ruleCandidate.name,
      };
      const rKey = ruleKey(rule);
      if (rules.has(rKey)) return invalid();
      rules.set(rKey, rule);
    }

    groups.set(gKey, {
      file: candidate.file,
      name: candidate.name,
      effective,
      rules,
    });
  }

  return { status: 'complete', groups };
}

function compareRuleIds(a: PrometheusRuleIdentifier, b: PrometheusRuleIdentifier): number {
  return compareStrings(a.kind, b.kind) || compareStrings(a.name, b.name);
}

/**
 * Flags retained alert and recording rules whose effective group evaluation
 * interval increased between two complete caller-normalized snapshots.
 * Does not assume a default interval, parse PromQL, estimate incident response
 * latency, or claim promtool execution.
 */
export function comparePrometheusRuleGroupIntervals(input: {
  readonly base: PrometheusRuleGroupSnapshot;
  readonly head: PrometheusRuleGroupSnapshot;
}): PrometheusRuleGroupIntervalsResult {
  if (!isPlainRecord(input)) return invalid();
  const missingDefaults: PrometheusMissingDefault[] = [];
  const base = normalizeSnapshot(input.base, 'base', missingDefaults);
  const head = normalizeSnapshot(input.head, 'head', missingDefaults);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      missingDefaults: [],
      observations: [],
      truncated: false,
      totalIncreasedGroups: 0,
    };
  }

  if (missingDefaults.length > 0) {
    missingDefaults.sort(
      (a, b) =>
        compareStrings(a.side, b.side) ||
        compareStrings(a.file, b.file) ||
        compareStrings(a.group, b.group),
    );
    return {
      validatorVersion: PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: [],
      missingDefaults,
      observations: [],
      truncated: false,
      totalIncreasedGroups: 0,
    };
  }

  const allObservations: PrometheusRuleIntervalObservation[] = [];

  for (const [key, baseGroup] of base.groups) {
    const headGroup = head.groups.get(key);
    if (!headGroup) continue;

    const prev = baseGroup.effective!;
    const curr = headGroup.effective!;
    if (curr.ms <= prev.ms) continue;

    const retainedRules: PrometheusRuleIdentifier[] = [];
    for (const [rKey, rule] of baseGroup.rules) {
      if (headGroup.rules.has(rKey)) {
        retainedRules.push(rule);
      }
    }
    if (retainedRules.length === 0) continue;

    retainedRules.sort(compareRuleIds);
    allObservations.push({
      evidenceLevel: 'static_tool',
      kind: 'evaluation_interval_increased',
      file: baseGroup.file,
      group: baseGroup.name,
      previous: prev,
      current: curr,
      rules: retainedRules,
    });
  }

  allObservations.sort(
    (a, b) => compareStrings(a.file, b.file) || compareStrings(a.group, b.group),
  );

  const totalIncreasedGroups = allObservations.length;
  const truncated = totalIncreasedGroups > MAX_OBSERVATIONS;
  const observations = truncated ? allObservations.slice(0, MAX_OBSERVATIONS) : allObservations;

  return {
    validatorVersion: PROMETHEUS_RULE_GROUP_INTERVALS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    observations,
    truncated,
    totalIncreasedGroups,
  };
}
