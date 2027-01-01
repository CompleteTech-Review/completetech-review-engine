/** Compares caller-normalized Prometheus alert hold durations between complete inventories. */
export const PROMETHEUS_ALERT_HOLD_CHANGES_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;

export interface PrometheusAlertHoldRule {
  readonly ruleset: string;
  readonly file: string;
  readonly group: string;
  readonly name: string;
  readonly line: number;
  /** Explicit effective hold duration in milliseconds; null represents unknown, not zero. */
  readonly holdDurationMs: number | null;
}

export type PrometheusAlertHoldInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusAlertHoldRule[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'partial' }
  | { readonly status: 'parse_failed' };

export type PrometheusAlertHoldChangeKind = 'introduced' | 'increased' | 'decreased';

export interface PrometheusAlertHoldChange {
  readonly ruleset: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly kind: PrometheusAlertHoldChangeKind;
  readonly beforeMs: number;
  readonly afterMs: number;
}

export type PrometheusAlertHoldUnknownReason = 'base-unknown' | 'head-unknown' | 'both-unknown';

export interface PrometheusAlertHoldUnknown {
  readonly ruleset: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly reason: PrometheusAlertHoldUnknownReason;
  readonly beforeMs: number | null;
  readonly afterMs: number | null;
}

export type PrometheusAlertHoldChangesResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_HOLD_CHANGES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly changes: readonly PrometheusAlertHoldChange[];
      readonly unknown: readonly PrometheusAlertHoldUnknown[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_HOLD_CHANGES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly changes: readonly [];
      readonly unknown: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
    !value.includes('\\') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validDurationMs(value: unknown): value is number | null {
  if (value === null) return true;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identityKey(rule: PrometheusAlertHoldRule): string {
  return JSON.stringify([rule.ruleset, rule.file, rule.group, rule.name]);
}

function compareIdentity(
  a: {
    readonly ruleset: string;
    readonly file: string;
    readonly group: string;
    readonly alert: string;
  },
  b: {
    readonly ruleset: string;
    readonly file: string;
    readonly group: string;
    readonly alert: string;
  },
): number {
  return (
    compareText(a.ruleset, b.ruleset) ||
    compareText(a.file, b.file) ||
    compareText(a.group, b.group) ||
    compareText(a.alert, b.alert)
  );
}

function normalizeInventory(
  value: unknown,
):
  | { readonly status: 'complete'; readonly byKey: Map<string, PrometheusAlertHoldRule> }
  | { readonly status: 'omitted' | 'partial' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'partial' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const byKey = new Map<string, PrometheusAlertHoldRule>();
  for (let i = 0; i < value.rules.length; i++) {
    if (!(i in value.rules)) return invalid();
    const candidate: unknown = value.rules[i];
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validFile(candidate.file) ||
      !validName(candidate.group) ||
      !validName(candidate.name) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1 ||
      !Object.prototype.hasOwnProperty.call(candidate, 'holdDurationMs') ||
      !validDurationMs(candidate.holdDurationMs)
    )
      return invalid();

    const rule: PrometheusAlertHoldRule = {
      ruleset: candidate.ruleset,
      file: candidate.file,
      group: candidate.group,
      name: candidate.name,
      line: candidate.line as number,
      holdDurationMs: candidate.holdDurationMs,
    };
    const key = identityKey(rule);
    if (byKey.has(key)) return invalid();
    byKey.set(key, rule);
  }
  return { status: 'complete', byKey };
}

/**
 * Compares effective hold durations for matched alert identities across complete inventories.
 * Ruleset, file, group, and alert name form the identity so cross-group or cross-file matches
 * cannot occur accidentally. Lost rules, added rules, labels, expressions, and notification
 * delivery are outside the scope of this comparison.
 */
export function comparePrometheusAlertHoldChanges(input: {
  readonly base: PrometheusAlertHoldInventory;
  readonly head: PrometheusAlertHoldInventory;
}): PrometheusAlertHoldChangesResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      changes: [],
      unknown: [],
    };
  }

  const changes: PrometheusAlertHoldChange[] = [];
  const unknown: PrometheusAlertHoldUnknown[] = [];

  for (const [key, before] of base.byKey) {
    const after = head.byKey.get(key);
    if (!after) continue;

    if (before.holdDurationMs === null || after.holdDurationMs === null) {
      const reason: PrometheusAlertHoldUnknownReason =
        before.holdDurationMs === null && after.holdDurationMs === null
          ? 'both-unknown'
          : before.holdDurationMs === null
            ? 'base-unknown'
            : 'head-unknown';
      unknown.push({
        ruleset: before.ruleset,
        file: before.file,
        group: before.group,
        alert: before.name,
        reason,
        beforeMs: before.holdDurationMs,
        afterMs: after.holdDurationMs,
      });
      continue;
    }

    if (before.holdDurationMs === after.holdDurationMs) continue;

    const kind: PrometheusAlertHoldChangeKind =
      before.holdDurationMs === 0
        ? 'introduced'
        : after.holdDurationMs > before.holdDurationMs
          ? 'increased'
          : 'decreased';
    changes.push({
      ruleset: before.ruleset,
      file: before.file,
      group: before.group,
      alert: before.name,
      kind,
      beforeMs: before.holdDurationMs,
      afterMs: after.holdDurationMs,
    });
  }

  changes.sort(compareIdentity);
  unknown.sort(compareIdentity);

  return {
    validatorVersion: PROMETHEUS_ALERT_HOLD_CHANGES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    changes,
    unknown,
  };
}
