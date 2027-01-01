/** Identifies alert tests whose fixed observation time drops below supplied sample coverage after a rule group query offset increases. */
export const PROMETHEUS_ALERT_GROUP_OFFSET_FIT_VERSION = '1.0.0';

const MAX_GROUPS = 10_000;
const MAX_RULES = 10_000;
const MAX_CASES = 20_000;
const MAX_TEXT = 1_024;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert group offset fit input');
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

export type PrometheusAlertGroupOffsetSelectorKind = 'direct' | 'unsupported';

export type PrometheusAlertGroupOffsetReason =
  | 'ambiguous_case_identity'
  | 'missing_case_identity'
  | 'missing_group'
  | 'missing_query_offset'
  | 'missing_timing'
  | 'unsupported_selector';

export interface PrometheusAlertGroupOffsetGroup {
  readonly file: string;
  readonly group: string;
  readonly previousQueryOffsetMs?: number | undefined;
  readonly currentQueryOffsetMs?: number | undefined;
}

export interface PrometheusAlertGroupOffsetRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

/** File and group may be omitted by a normalizer that only retained the alert name. */
export interface PrometheusAlertGroupOffsetCase {
  readonly id: string;
  readonly file?: string | undefined;
  readonly group?: string | undefined;
  readonly alert: string;
  readonly selectorKind?: PrometheusAlertGroupOffsetSelectorKind | undefined;
  /** Fixed evaluation instant in nonnegative integer milliseconds. */
  readonly evalMs?: number | undefined;
  /** First exact sample instant supplied for the direct selector. */
  readonly firstSampleMs?: number | undefined;
  /** Last exact sample instant supplied for the direct selector. */
  readonly lastSampleMs?: number | undefined;
}

export interface PrometheusAlertGroupOffsetFitInput {
  readonly groups: readonly PrometheusAlertGroupOffsetGroup[];
  readonly rules: readonly PrometheusAlertGroupOffsetRule[];
  readonly cases: readonly PrometheusAlertGroupOffsetCase[];
}

export interface PrometheusAlertGroupOffsetCaseFinding {
  readonly caseId: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly evalMs: number;
  readonly previousEffectiveQueryMs: number;
  readonly currentEffectiveQueryMs: number;
  readonly firstSampleMs: number;
  readonly lastSampleMs: number;
}

export interface PrometheusAlertGroupOffsetAlertResult {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly previousQueryOffsetMs: number | null;
  readonly currentQueryOffsetMs: number | null;
  readonly newlyUncoveredCases: readonly PrometheusAlertGroupOffsetCaseFinding[];
  readonly status: 'complete' | 'inconclusive';
  readonly reasons: readonly PrometheusAlertGroupOffsetReason[];
}

export interface PrometheusAlertGroupOffsetFitResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_GROUP_OFFSET_FIT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly alerts: readonly PrometheusAlertGroupOffsetAlertResult[];
  readonly newlyUncovered: readonly PrometheusAlertGroupOffsetCaseFinding[];
}

const groupKey = (file: string, group: string) => JSON.stringify([file, group]);
const ruleKey = (file: string, group: string, alert: string) =>
  JSON.stringify([file, group, alert]);

function compareFinding(
  a: PrometheusAlertGroupOffsetCaseFinding,
  b: PrometheusAlertGroupOffsetCaseFinding,
) {
  return (
    compare(a.file, b.file) ||
    compare(a.group, b.group) ||
    compare(a.alert, b.alert) ||
    compare(a.caseId, b.caseId)
  );
}

/**
 * Compares old and new effective query instants (`evalMs - queryOffsetMs`) against explicit
 * sample coverage bounds for direct selectors using only normalized caller-supplied timestamps.
 * It does not parse rule files, execute promtool, evaluate PromQL, or model lookback behavior.
 */
export function comparePrometheusAlertGroupOffsetFit(
  input: PrometheusAlertGroupOffsetFitInput,
): PrometheusAlertGroupOffsetFitResult {
  if (
    !record(input) ||
    !Array.isArray(input.groups) ||
    input.groups.length > MAX_GROUPS ||
    !Array.isArray(input.rules) ||
    input.rules.length > MAX_RULES ||
    !Array.isArray(input.cases) ||
    input.cases.length > MAX_CASES
  ) {
    return invalid();
  }

  const groupsByKey = new Map<string, PrometheusAlertGroupOffsetGroup>();
  for (const candidate of input.groups) {
    if (
      !record(candidate) ||
      !safePath(candidate.file) ||
      !safeText(candidate.group) ||
      (candidate.previousQueryOffsetMs !== undefined && !safeMs(candidate.previousQueryOffsetMs)) ||
      (candidate.currentQueryOffsetMs !== undefined && !safeMs(candidate.currentQueryOffsetMs))
    ) {
      return invalid();
    }
    const key = groupKey(candidate.file, candidate.group);
    if (groupsByKey.has(key)) return invalid();
    groupsByKey.set(key, {
      file: candidate.file,
      group: candidate.group,
      ...(candidate.previousQueryOffsetMs === undefined
        ? {}
        : { previousQueryOffsetMs: candidate.previousQueryOffsetMs }),
      ...(candidate.currentQueryOffsetMs === undefined
        ? {}
        : { currentQueryOffsetMs: candidate.currentQueryOffsetMs }),
    });
  }

  const rules: PrometheusAlertGroupOffsetRule[] = [];
  const ruleKeys = new Set<string>();
  const rulesByAlert = new Map<string, PrometheusAlertGroupOffsetRule[]>();
  for (const candidate of input.rules) {
    if (
      !record(candidate) ||
      !safePath(candidate.file) ||
      !safeText(candidate.group) ||
      !safeText(candidate.alert)
    ) {
      return invalid();
    }
    const key = ruleKey(candidate.file, candidate.group, candidate.alert);
    if (ruleKeys.has(key)) return invalid();
    ruleKeys.add(key);
    const normalized: PrometheusAlertGroupOffsetRule = {
      file: candidate.file,
      group: candidate.group,
      alert: candidate.alert,
    };
    rules.push(normalized);
    const list = rulesByAlert.get(normalized.alert);
    if (list) list.push(normalized);
    else rulesByAlert.set(normalized.alert, [normalized]);
  }

  const caseIds = new Set<string>();
  const casesByAlert = new Map<string, PrometheusAlertGroupOffsetCase[]>();
  for (const candidate of input.cases) {
    if (
      !record(candidate) ||
      !safeText(candidate.id) ||
      (candidate.file !== undefined && !safePath(candidate.file)) ||
      (candidate.group !== undefined && !safeText(candidate.group)) ||
      !safeText(candidate.alert) ||
      (candidate.selectorKind !== undefined &&
        candidate.selectorKind !== 'direct' &&
        candidate.selectorKind !== 'unsupported') ||
      (candidate.evalMs !== undefined && !safeMs(candidate.evalMs)) ||
      (candidate.firstSampleMs !== undefined && !safeMs(candidate.firstSampleMs)) ||
      (candidate.lastSampleMs !== undefined && !safeMs(candidate.lastSampleMs))
    ) {
      return invalid();
    }
    if (
      candidate.firstSampleMs !== undefined &&
      candidate.lastSampleMs !== undefined &&
      candidate.firstSampleMs > candidate.lastSampleMs
    ) {
      return invalid();
    }
    if (caseIds.has(candidate.id)) return invalid();
    caseIds.add(candidate.id);
    const normalized: PrometheusAlertGroupOffsetCase = {
      id: candidate.id,
      ...(candidate.file === undefined ? {} : { file: candidate.file }),
      ...(candidate.group === undefined ? {} : { group: candidate.group }),
      alert: candidate.alert,
      ...(candidate.selectorKind === undefined ? {} : { selectorKind: candidate.selectorKind }),
      ...(candidate.evalMs === undefined ? {} : { evalMs: candidate.evalMs }),
      ...(candidate.firstSampleMs === undefined ? {} : { firstSampleMs: candidate.firstSampleMs }),
      ...(candidate.lastSampleMs === undefined ? {} : { lastSampleMs: candidate.lastSampleMs }),
    };
    const list = casesByAlert.get(normalized.alert);
    if (list) list.push(normalized);
    else casesByAlert.set(normalized.alert, [normalized]);
  }

  const newlyUncovered: PrometheusAlertGroupOffsetCaseFinding[] = [];
  const alerts: PrometheusAlertGroupOffsetAlertResult[] = rules.map((rule) => {
    const reasons = new Set<PrometheusAlertGroupOffsetReason>();
    const newlyUncoveredCases: PrometheusAlertGroupOffsetCaseFinding[] = [];
    const groupEntry = groupsByKey.get(groupKey(rule.file, rule.group));
    const hasOffsets =
      groupEntry !== undefined &&
      groupEntry.previousQueryOffsetMs !== undefined &&
      groupEntry.currentQueryOffsetMs !== undefined;

    if (groupEntry === undefined) {
      reasons.add('missing_group');
    } else if (!hasOffsets) {
      reasons.add('missing_query_offset');
    }

    const candidates = casesByAlert.get(rule.alert) ?? [];
    const matching = candidates.filter(
      (item) =>
        (item.file === undefined || item.file === rule.file) &&
        (item.group === undefined || item.group === rule.group),
    );
    const alertRules = rulesByAlert.get(rule.alert) ?? [];

    for (const item of matching) {
      const matchingRuleCount = alertRules.filter(
        (candidate) =>
          (item.file === undefined || candidate.file === item.file) &&
          (item.group === undefined || candidate.group === item.group),
      ).length;
      if (matchingRuleCount !== 1) {
        reasons.add('ambiguous_case_identity');
        continue;
      }
      if (item.file !== rule.file || item.group !== rule.group) {
        reasons.add('missing_case_identity');
        continue;
      }
      if (item.selectorKind !== 'direct') {
        reasons.add('unsupported_selector');
        continue;
      }
      if (
        item.evalMs === undefined ||
        item.firstSampleMs === undefined ||
        item.lastSampleMs === undefined
      ) {
        reasons.add('missing_timing');
        continue;
      }
      if (!hasOffsets) continue;

      const previousOffset = BigInt(groupEntry.previousQueryOffsetMs!);
      const currentOffset = BigInt(groupEntry.currentQueryOffsetMs!);
      if (currentOffset <= previousOffset) continue;

      const evalMs = BigInt(item.evalMs);
      const firstSample = BigInt(item.firstSampleMs);
      const lastSample = BigInt(item.lastSampleMs);
      const previousEffective = evalMs - previousOffset;
      const currentEffective = evalMs - currentOffset;
      const previouslyCovered = previousEffective >= firstSample && previousEffective <= lastSample;
      const currentlyCovered = currentEffective >= firstSample && currentEffective <= lastSample;
      if (previouslyCovered && !currentlyCovered) {
        const finding: PrometheusAlertGroupOffsetCaseFinding = {
          caseId: item.id,
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          evalMs: item.evalMs,
          previousEffectiveQueryMs: Number(previousEffective),
          currentEffectiveQueryMs: Number(currentEffective),
          firstSampleMs: item.firstSampleMs,
          lastSampleMs: item.lastSampleMs,
        };
        newlyUncoveredCases.push(finding);
        newlyUncovered.push(finding);
      }
    }

    newlyUncoveredCases.sort(compareFinding);
    const sortedReasons = [...reasons].sort(compare);
    return {
      file: rule.file,
      group: rule.group,
      alert: rule.alert,
      previousQueryOffsetMs:
        groupEntry?.previousQueryOffsetMs === undefined ? null : groupEntry.previousQueryOffsetMs,
      currentQueryOffsetMs:
        groupEntry?.currentQueryOffsetMs === undefined ? null : groupEntry.currentQueryOffsetMs,
      newlyUncoveredCases,
      status: sortedReasons.length > 0 ? 'inconclusive' : 'complete',
      reasons: sortedReasons,
    };
  });

  alerts.sort(
    (a, b) => compare(a.file, b.file) || compare(a.group, b.group) || compare(a.alert, b.alert),
  );
  newlyUncovered.sort(compareFinding);

  return {
    validatorVersion: PROMETHEUS_ALERT_GROUP_OFFSET_FIT_VERSION,
    evidenceCeiling: 'static_tool',
    alerts,
    newlyUncovered,
  };
}
