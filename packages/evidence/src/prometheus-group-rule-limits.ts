/** Compares caller-normalized Prometheus group limits without evaluating rule expressions. */
export const PROMETHEUS_GROUP_RULE_LIMITS_VERSION = '1.0.0';

const GROUP_LIMIT = 10_000;
const RULES_PER_GROUP_LIMIT = 10_000;

export type PrometheusEffectiveGroupLimit =
  | { readonly status: 'finite'; readonly value: number }
  | { readonly status: 'unlimited' }
  | { readonly status: 'unknown' }
  | { readonly status: 'unresolved' };

export interface PrometheusGroupRuleIdentity {
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly line: number;
}

export interface PrometheusRuleGroupLimitDeclaration {
  readonly source: string;
  readonly file: string;
  readonly group: string;
  readonly location: { readonly line: number };
  readonly limit: PrometheusEffectiveGroupLimit;
  readonly rules: readonly PrometheusGroupRuleIdentity[];
}

export type PrometheusGroupRuleLimitInventory =
  | { readonly status: 'complete'; readonly groups: readonly PrometheusRuleGroupLimitDeclaration[] }
  | { readonly status: 'omitted' | 'parse_failed' | 'incomplete' };

export interface PrometheusGroupRuleLimitChange {
  readonly source: string;
  readonly file: string;
  readonly group: string;
  readonly location: { readonly line: number };
  readonly change: 'newly_finite' | 'lowered';
  readonly previousLimit: PrometheusEffectiveGroupLimit;
  readonly currentLimit: { readonly status: 'finite'; readonly value: number };
  readonly affectedRules: readonly PrometheusGroupRuleIdentity[];
  readonly affectedRulesTruncated: boolean;
}

export type PrometheusGroupRuleLimitResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_GROUP_RULE_LIMITS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly changes: readonly PrometheusGroupRuleLimitChange[];
      readonly totalChanges: number;
      readonly truncated: boolean;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_GROUP_RULE_LIMITS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'uncertain';
      readonly reason: 'incomplete_inventory' | 'unknown_limit' | 'ambiguous_group';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly groups: readonly {
        readonly side: 'base' | 'head';
        readonly source: string;
        readonly file: string;
        readonly group: string;
      }[];
      readonly changes: readonly [];
      readonly totalChanges: 0;
      readonly truncated: false;
    };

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
    value.length > 0 &&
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
function compareRule(a: PrometheusGroupRuleIdentity, b: PrometheusGroupRuleIdentity): number {
  return compareText(a.kind, b.kind) || compareText(a.name, b.name) || a.line - b.line;
}
function validLimit(value: unknown): value is PrometheusEffectiveGroupLimit {
  if (!isRecord(value)) return false;
  if (value.status === 'unlimited' || value.status === 'unknown' || value.status === 'unresolved')
    return true;
  return (
    value.status === 'finite' && Number.isSafeInteger(value.value) && (value.value as number) >= 0
  );
}
function normalizeInventory(
  value: unknown,
):
  | { status: 'complete'; groups: PrometheusRuleGroupLimitDeclaration[] }
  | { status: 'omitted' | 'parse_failed' | 'incomplete' } {
  if (!isRecord(value)) return invalid();
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'incomplete'
  )
    return { status: value.status };
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.groups) ||
    value.groups.length > GROUP_LIMIT
  )
    return invalid();
  const groups: PrometheusRuleGroupLimitDeclaration[] = [];
  for (const candidate of value.groups) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.source) ||
      !validFile(candidate.file) ||
      !validName(candidate.group) ||
      !isRecord(candidate.location) ||
      !Number.isSafeInteger(candidate.location.line) ||
      (candidate.location.line as number) < 1 ||
      !validLimit(candidate.limit) ||
      !Array.isArray(candidate.rules) ||
      candidate.rules.length > RULES_PER_GROUP_LIMIT
    )
      return invalid();
    const seen = new Set<string>();
    const rules: PrometheusGroupRuleIdentity[] = [];
    for (const rule of candidate.rules) {
      if (
        !isRecord(rule) ||
        (rule.kind !== 'alert' && rule.kind !== 'recording') ||
        !validName(rule.name) ||
        !Number.isSafeInteger(rule.line) ||
        (rule.line as number) < 1
      )
        return invalid();
      const key = JSON.stringify([rule.kind, rule.name, rule.line]);
      if (seen.has(key)) return invalid();
      seen.add(key);
      rules.push({ kind: rule.kind, name: rule.name, line: rule.line as number });
    }
    rules.sort(compareRule);
    groups.push({
      source: candidate.source,
      file: candidate.file,
      group: candidate.group,
      location: { line: candidate.location.line as number },
      limit: candidate.limit as PrometheusEffectiveGroupLimit,
      rules,
    });
  }
  return { status: 'complete', groups };
}
function identity(
  group: Pick<PrometheusRuleGroupLimitDeclaration, 'source' | 'file' | 'group'>,
): string {
  return JSON.stringify([group.source, group.file, group.group]);
}
function compareGroup(
  a: PrometheusRuleGroupLimitDeclaration,
  b: PrometheusRuleGroupLimitDeclaration,
): number {
  return (
    compareText(a.source, b.source) || compareText(a.file, b.file) || compareText(a.group, b.group)
  );
}

/** Reports newly finite or lowered explicit limits for uniquely matched source/file/group identities. */
export function comparePrometheusGroupRuleLimits(input: {
  readonly base: PrometheusGroupRuleLimitInventory;
  readonly head: PrometheusGroupRuleLimitInventory;
}): PrometheusGroupRuleLimitResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable,
      groups: [],
      changes: [],
      totalChanges: 0,
      truncated: false,
    };
  }

  const baseCounts = new Map<string, number>();
  const headCounts = new Map<string, number>();
  for (const group of base.groups)
    baseCounts.set(identity(group), (baseCounts.get(identity(group)) ?? 0) + 1);
  for (const group of head.groups)
    headCounts.set(identity(group), (headCounts.get(identity(group)) ?? 0) + 1);
  const ambiguous = [
    ...base.groups
      .filter((group) => (baseCounts.get(identity(group)) ?? 0) > 1)
      .map((group) => ({ side: 'base' as const, ...group })),
    ...head.groups
      .filter((group) => (headCounts.get(identity(group)) ?? 0) > 1)
      .map((group) => ({ side: 'head' as const, ...group })),
  ];
  if (ambiguous.length) {
    ambiguous.sort((a, b) => compareText(a.side, b.side) || compareGroup(a, b));
    return {
      validatorVersion: PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'ambiguous_group',
      unavailable: [],
      groups: ambiguous.map(({ side, source, file, group }) => ({ side, source, file, group })),
      changes: [],
      totalChanges: 0,
      truncated: false,
    };
  }

  const baseById = new Map(base.groups.map((group) => [identity(group), group]));
  const headById = new Map(head.groups.map((group) => [identity(group), group]));
  const uncertain = [
    ...base.groups
      .filter(
        (group) =>
          headById.has(identity(group)) &&
          (group.limit.status === 'unknown' || group.limit.status === 'unresolved'),
      )
      .map((group) => ({ side: 'base' as const, ...group })),
    ...head.groups
      .filter(
        (group) =>
          baseById.has(identity(group)) &&
          (group.limit.status === 'unknown' || group.limit.status === 'unresolved'),
      )
      .map((group) => ({ side: 'head' as const, ...group })),
  ];
  if (uncertain.length) {
    uncertain.sort((a, b) => compareText(a.side, b.side) || compareGroup(a, b));
    return {
      validatorVersion: PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'unknown_limit',
      unavailable: [],
      groups: uncertain.map(({ side, source, file, group }) => ({ side, source, file, group })),
      changes: [],
      totalChanges: 0,
      truncated: false,
    };
  }

  const changes: PrometheusGroupRuleLimitChange[] = [];
  for (const current of head.groups) {
    const previous = baseById.get(identity(current));
    if (!previous || current.limit.status !== 'finite') continue;
    let change: 'newly_finite' | 'lowered' | undefined;
    if (previous.limit.status === 'unlimited') change = 'newly_finite';
    else if (previous.limit.status === 'finite' && current.limit.value < previous.limit.value)
      change = 'lowered';
    if (!change) continue;
    const affectedRules = current.rules;
    changes.push({
      source: current.source,
      file: current.file,
      group: current.group,
      location: current.location,
      change,
      previousLimit: previous.limit,
      currentLimit: current.limit,
      affectedRules: affectedRules.slice(0, 100),
      affectedRulesTruncated: affectedRules.length > 100,
    });
  }
  changes.sort(
    (a, b) =>
      compareText(a.source, b.source) ||
      compareText(a.file, b.file) ||
      compareText(a.group, b.group),
  );
  return {
    validatorVersion: PROMETHEUS_GROUP_RULE_LIMITS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    changes: changes.slice(0, 1000),
    totalChanges: changes.length,
    truncated: changes.length > 1000,
  };
}
