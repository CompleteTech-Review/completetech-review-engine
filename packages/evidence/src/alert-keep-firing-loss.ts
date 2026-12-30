import type { PrometheusRuleDeclaration } from './prometheus-alert-loss.js';

/** Compares explicit keep_firing_for intervals of retained Prometheus alerts; no parsing or queries. */
export const ALERT_KEEP_FIRING_LOSS_VERSION = '1.0.0';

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

export type AlertKeepFiringObservation =
  | { readonly status: 'fixed'; readonly duration: string }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

export interface AlertKeepFiringRuleDeclaration extends PrometheusRuleDeclaration {
  readonly keepFiringFor?: AlertKeepFiringObservation;
  readonly forDuration?: AlertKeepFiringObservation;
}

export type AlertKeepFiringInventory =
  | { readonly status: 'complete'; readonly rules: readonly AlertKeepFiringRuleDeclaration[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface AlertKeepFiringLocation {
  readonly file: string;
  readonly line: number;
}

export interface AlertKeepFiringChange {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly kind: 'shortened' | 'removed';
  readonly previousDurationMs: number;
  readonly currentDurationMs: number | null;
  readonly previousLocations: readonly AlertKeepFiringLocation[];
  readonly currentLocations: readonly AlertKeepFiringLocation[];
  readonly policyDecision: 'not_evaluated';
}

export interface AlertKeepFiringUnresolved {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly reason: 'incomplete-observation' | 'ambiguous-multiple-declarations';
  readonly previousLocations: readonly AlertKeepFiringLocation[];
  readonly currentLocations: readonly AlertKeepFiringLocation[];
}

export type AlertKeepFiringLossResult =
  | {
      readonly validatorVersion: typeof ALERT_KEEP_FIRING_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly changes: readonly AlertKeepFiringChange[];
      readonly unresolved: readonly AlertKeepFiringUnresolved[];
    }
  | {
      readonly validatorVersion: typeof ALERT_KEEP_FIRING_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly changes: readonly [];
      readonly unresolved: readonly [];
    };

type NormalizedObservation =
  | { readonly status: 'fixed'; readonly durationMs: number }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

interface NormalizedAlertDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly keepFiringFor: NormalizedObservation;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareLocation(a: AlertKeepFiringLocation, b: AlertKeepFiringLocation): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}

function compareIdentity(
  a: { readonly ruleset: string; readonly group: string; readonly alert: string },
  b: { readonly ruleset: string; readonly group: string; readonly alert: string },
): number {
  return (
    compareNames(a.ruleset, b.ruleset) ||
    compareNames(a.group, b.group) ||
    compareNames(a.alert, b.alert)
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
    value.length <= 1024 &&
    value.length > 0 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseFixedDurationMs(raw: unknown): number {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_DURATION_LENGTH) {
    return invalid();
  }
  if (raw === '0') return 0;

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
  return Number(totalMs);
}

function normalizeObservation(value: unknown): NormalizedObservation {
  if (value === undefined) return { status: 'unknown' };
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted') return { status: 'omitted' };
  if (value.status === 'unknown') return { status: 'unknown' };
  if (value.status === 'fixed') {
    return { status: 'fixed', durationMs: parseFixedDurationMs(value.duration) };
  }
  return invalid();
}

function logicalKey(rule: {
  readonly ruleset: string;
  readonly group: string;
  readonly name: string;
}): string {
  return JSON.stringify([rule.ruleset, rule.group, 'alert', rule.name]);
}

function normalizeInventory(
  value: unknown,
):
  | { readonly status: 'complete'; readonly alerts: Map<string, NormalizedAlertDeclaration[]> }
  | { readonly status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT
  ) {
    return invalid();
  }

  const locations = new Set<string>();
  const alerts = new Map<string, NormalizedAlertDeclaration[]>();
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      (candidate.kind !== 'alert' && candidate.kind !== 'recording') ||
      !validName(candidate.name) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    ) {
      return invalid();
    }

    const locationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.kind,
      candidate.name,
      candidate.file,
      candidate.line,
    ]);
    if (locations.has(locationKey)) return invalid();
    locations.add(locationKey);

    if (candidate.forDuration !== undefined) {
      normalizeObservation(candidate.forDuration);
    }

    if (candidate.kind !== 'alert') continue;

    const normalized: NormalizedAlertDeclaration = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      name: candidate.name,
      file: candidate.file,
      line: candidate.line as number,
      keepFiringFor: normalizeObservation(candidate.keepFiringFor),
    };
    const key = logicalKey(normalized);
    const list = alerts.get(key);
    if (list) list.push(normalized);
    else alerts.set(key, [normalized]);
  }

  return { status: 'complete', alerts };
}

function summarizeDeclarations(
  declarations: readonly NormalizedAlertDeclaration[],
):
  | { readonly state: 'fixed'; readonly durationMs: number }
  | { readonly state: 'omitted' }
  | { readonly state: 'incomplete' }
  | { readonly state: 'ambiguous' } {
  if (declarations.some((declaration) => declaration.keepFiringFor.status === 'unknown')) {
    return { state: 'incomplete' };
  }
  let seen: NormalizedObservation | undefined;
  for (const declaration of declarations) {
    const obs = declaration.keepFiringFor;
    if (obs.status === 'unknown') return { state: 'incomplete' };
    if (seen === undefined) {
      seen = obs;
      continue;
    }
    if (seen.status !== obs.status) return { state: 'ambiguous' };
    if (seen.status === 'fixed' && obs.status === 'fixed' && seen.durationMs !== obs.durationMs) {
      return { state: 'ambiguous' };
    }
  }
  if (seen === undefined) return { state: 'incomplete' };
  return seen.status === 'fixed'
    ? { state: 'fixed', durationMs: seen.durationMs }
    : { state: 'omitted' };
}

function sortedLocations(
  declarations: readonly NormalizedAlertDeclaration[],
): AlertKeepFiringLocation[] {
  return declarations.map(({ file, line }) => ({ file, line })).sort(compareLocation);
}

/**
 * Compares explicit keep_firing_for intervals of alerts retained across complete base and head
 * inventories. Initial `for` changes are ignored, disappeared alerts and recording rules are
 * excluded, and policy acceptability is not evaluated.
 */
export function compareAlertKeepFiringLoss(input: {
  readonly base: AlertKeepFiringInventory;
  readonly head: AlertKeepFiringInventory;
}): AlertKeepFiringLossResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: ALERT_KEEP_FIRING_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      changes: [],
      unresolved: [],
    };
  }

  const changes: AlertKeepFiringChange[] = [];
  const unresolved: AlertKeepFiringUnresolved[] = [];

  for (const [key, baseDeclarations] of base.alerts) {
    const headDeclarations = head.alerts.get(key);
    if (!headDeclarations) continue;

    const first = baseDeclarations[0]!;
    const baseSummary = summarizeDeclarations(baseDeclarations);
    const headSummary = summarizeDeclarations(headDeclarations);

    if (baseSummary.state === 'incomplete' || headSummary.state === 'incomplete') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.name,
        reason: 'incomplete-observation',
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
      });
      continue;
    }

    if (baseSummary.state === 'ambiguous' || headSummary.state === 'ambiguous') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.name,
        reason: 'ambiguous-multiple-declarations',
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
      });
      continue;
    }

    if (baseSummary.state !== 'fixed') continue;

    if (headSummary.state === 'omitted') {
      changes.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.name,
        kind: 'removed',
        previousDurationMs: baseSummary.durationMs,
        currentDurationMs: null,
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
        policyDecision: 'not_evaluated',
      });
    } else if (headSummary.durationMs < baseSummary.durationMs) {
      changes.push({
        ruleset: first.ruleset,
        group: first.group,
        alert: first.name,
        kind: 'shortened',
        previousDurationMs: baseSummary.durationMs,
        currentDurationMs: headSummary.durationMs,
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
        policyDecision: 'not_evaluated',
      });
    }
  }

  changes.sort(compareIdentity);
  unresolved.sort(compareIdentity);

  return {
    validatorVersion: ALERT_KEEP_FIRING_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    changes,
    unresolved,
  };
}
