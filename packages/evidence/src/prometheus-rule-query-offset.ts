/**
 * Compares explicit query_offset settings for retained Prometheus rule groups across two
 * complete, caller-normalized inventories. No rule parsing, promtool execution, or outage
 * prediction is performed.
 */
export const PROMETHEUS_RULE_QUERY_OFFSET_VERSION = '1.0.0';

const GROUP_LIMIT = 10_000;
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

export type PrometheusRuleDurationObservation =
  | { readonly status: 'fixed'; readonly duration: string }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

export type PrometheusRuleGlobalDefaultOffset =
  { readonly status: 'fixed'; readonly duration: string } | { readonly status: 'unknown' };

export interface PrometheusRuleQueryOffsetGroupDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly file: string;
  readonly line: number;
  readonly queryOffset?: PrometheusRuleDurationObservation;
  readonly effectiveQueryOffset?: PrometheusRuleDurationObservation;
  readonly interval?: PrometheusRuleDurationObservation;
}

export type PrometheusRuleQueryOffsetInventory =
  | {
      readonly status: 'complete';
      readonly groups: readonly PrometheusRuleQueryOffsetGroupDeclaration[];
      readonly globalDefaultOffset?: PrometheusRuleGlobalDefaultOffset;
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusRuleQueryOffsetLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusRuleQueryOffsetChange {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'increased' | 'decreased';
  readonly previousOffsetMs: number;
  readonly currentOffsetMs: number;
  readonly deltaMs: number;
  readonly previousLocations: readonly PrometheusRuleQueryOffsetLocation[];
  readonly currentLocations: readonly PrometheusRuleQueryOffsetLocation[];
  readonly policyDecision: 'not_evaluated';
}

export interface PrometheusRuleQueryOffsetUnresolved {
  readonly ruleset: string;
  readonly group: string;
  readonly reason:
    'incomplete-observation' | 'omitted-with-unknown-default' | 'ambiguous-multiple-declarations';
  readonly previousLocations: readonly PrometheusRuleQueryOffsetLocation[];
  readonly currentLocations: readonly PrometheusRuleQueryOffsetLocation[];
}

export type PrometheusRuleQueryOffsetResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_QUERY_OFFSET_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly changes: readonly PrometheusRuleQueryOffsetChange[];
      readonly unresolved: readonly PrometheusRuleQueryOffsetUnresolved[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_QUERY_OFFSET_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly changes: readonly [];
      readonly unresolved: readonly [];
    };

type NormalizedDurationObservation =
  | { readonly status: 'fixed'; readonly durationMs: number }
  | { readonly status: 'omitted' }
  | { readonly status: 'unknown' };

type ResolvedGroupOffset =
  | { readonly status: 'fixed'; readonly offsetMs: number }
  | { readonly status: 'omitted-unknown-default' }
  | { readonly status: 'incomplete' };

interface NormalizedGroupDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly file: string;
  readonly line: number;
  readonly resolvedOffset: ResolvedGroupOffset;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareLocation(
  a: PrometheusRuleQueryOffsetLocation,
  b: PrometheusRuleQueryOffsetLocation,
): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}

function compareIdentity(
  a: { readonly ruleset: string; readonly group: string },
  b: { readonly ruleset: string; readonly group: string },
): number {
  return compareNames(a.ruleset, b.ruleset) || compareNames(a.group, b.group);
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

function normalizeObservation(value: unknown): NormalizedDurationObservation {
  if (value === undefined) return { status: 'unknown' };
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted') return { status: 'omitted' };
  if (value.status === 'unknown') return { status: 'unknown' };
  if (value.status === 'fixed') {
    return { status: 'fixed', durationMs: parseFixedDurationMs(value.duration) };
  }
  return invalid();
}

function normalizeGlobalDefault(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return invalid();
  if (value.status === 'unknown') return undefined;
  if (value.status === 'fixed') return parseFixedDurationMs(value.duration);
  return invalid();
}

function logicalKey(group: { readonly ruleset: string; readonly group: string }): string {
  return JSON.stringify([group.ruleset, group.group]);
}

function resolveOffset(
  queryOffset: NormalizedDurationObservation,
  effectiveQueryOffset: NormalizedDurationObservation | undefined,
  globalDefaultMs: number | undefined,
): ResolvedGroupOffset {
  if (queryOffset.status === 'fixed') {
    return { status: 'fixed', offsetMs: queryOffset.durationMs };
  }
  if (queryOffset.status === 'unknown') {
    return { status: 'incomplete' };
  }
  if (effectiveQueryOffset?.status === 'fixed') {
    return { status: 'fixed', offsetMs: effectiveQueryOffset.durationMs };
  }
  if (globalDefaultMs !== undefined) {
    return { status: 'fixed', offsetMs: globalDefaultMs };
  }
  return { status: 'omitted-unknown-default' };
}

function normalizeInventory(
  value: unknown,
):
  | { readonly status: 'complete'; readonly groups: Map<string, NormalizedGroupDeclaration[]> }
  | { readonly status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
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

  const globalDefaultMs = normalizeGlobalDefault(value.globalDefaultOffset);
  const locations = new Set<string>();
  const groups = new Map<string, NormalizedGroupDeclaration[]>();

  for (const candidate of value.groups) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    ) {
      return invalid();
    }

    const locationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.file,
      candidate.line,
    ]);
    if (locations.has(locationKey)) return invalid();
    locations.add(locationKey);

    if (candidate.interval !== undefined) {
      normalizeObservation(candidate.interval);
    }

    const queryOffset = normalizeObservation(candidate.queryOffset);
    const effectiveQueryOffset =
      candidate.effectiveQueryOffset !== undefined
        ? normalizeObservation(candidate.effectiveQueryOffset)
        : undefined;

    const normalized: NormalizedGroupDeclaration = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      file: candidate.file,
      line: candidate.line as number,
      resolvedOffset: resolveOffset(queryOffset, effectiveQueryOffset, globalDefaultMs),
    };
    const key = logicalKey(normalized);
    const list = groups.get(key);
    if (list) list.push(normalized);
    else groups.set(key, [normalized]);
  }

  return { status: 'complete', groups };
}

function summarizeDeclarations(
  declarations: readonly NormalizedGroupDeclaration[],
):
  | { readonly state: 'fixed'; readonly offsetMs: number }
  | { readonly state: 'incomplete' }
  | { readonly state: 'omitted-unknown-default' }
  | { readonly state: 'ambiguous' } {
  if (declarations.some((declaration) => declaration.resolvedOffset.status === 'incomplete')) {
    return { state: 'incomplete' };
  }
  if (
    declarations.some(
      (declaration) => declaration.resolvedOffset.status === 'omitted-unknown-default',
    )
  ) {
    return { state: 'omitted-unknown-default' };
  }

  let seenOffsetMs: number | undefined;
  for (const declaration of declarations) {
    const offset = declaration.resolvedOffset;
    if (offset.status !== 'fixed') return { state: 'incomplete' };
    if (seenOffsetMs === undefined) {
      seenOffsetMs = offset.offsetMs;
      continue;
    }
    if (seenOffsetMs !== offset.offsetMs) {
      return { state: 'ambiguous' };
    }
  }
  if (seenOffsetMs === undefined) return { state: 'incomplete' };
  return { state: 'fixed', offsetMs: seenOffsetMs };
}

function sortedLocations(
  declarations: readonly NormalizedGroupDeclaration[],
): PrometheusRuleQueryOffsetLocation[] {
  return declarations.map(({ file, line }) => ({ file, line })).sort(compareLocation);
}

/**
 * Compares explicit query_offset settings for rule groups retained across complete base and head
 * inventories. Evaluation interval changes are validated but ignored, renamed groups are treated
 * as distinct identities, and omitted offsets with unknown global defaults are reported as
 * unresolved unless the caller supplies an effective value.
 */
export function comparePrometheusRuleQueryOffsets(input: {
  readonly base: PrometheusRuleQueryOffsetInventory;
  readonly head: PrometheusRuleQueryOffsetInventory;
}): PrometheusRuleQueryOffsetResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      changes: [],
      unresolved: [],
    };
  }

  const changes: PrometheusRuleQueryOffsetChange[] = [];
  const unresolved: PrometheusRuleQueryOffsetUnresolved[] = [];

  for (const [key, baseDeclarations] of base.groups) {
    const headDeclarations = head.groups.get(key);
    if (!headDeclarations) continue;

    const first = baseDeclarations[0]!;
    const baseSummary = summarizeDeclarations(baseDeclarations);
    const headSummary = summarizeDeclarations(headDeclarations);

    if (baseSummary.state === 'incomplete' || headSummary.state === 'incomplete') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        reason: 'incomplete-observation',
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
      });
      continue;
    }

    if (
      baseSummary.state === 'omitted-unknown-default' ||
      headSummary.state === 'omitted-unknown-default'
    ) {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        reason: 'omitted-with-unknown-default',
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
      });
      continue;
    }

    if (baseSummary.state === 'ambiguous' || headSummary.state === 'ambiguous') {
      unresolved.push({
        ruleset: first.ruleset,
        group: first.group,
        reason: 'ambiguous-multiple-declarations',
        previousLocations: sortedLocations(baseDeclarations),
        currentLocations: sortedLocations(headDeclarations),
      });
      continue;
    }

    if (headSummary.offsetMs === baseSummary.offsetMs) continue;

    changes.push({
      ruleset: first.ruleset,
      group: first.group,
      kind: headSummary.offsetMs > baseSummary.offsetMs ? 'increased' : 'decreased',
      previousOffsetMs: baseSummary.offsetMs,
      currentOffsetMs: headSummary.offsetMs,
      deltaMs: headSummary.offsetMs - baseSummary.offsetMs,
      previousLocations: sortedLocations(baseDeclarations),
      currentLocations: sortedLocations(headDeclarations),
      policyDecision: 'not_evaluated',
    });
  }

  changes.sort(compareIdentity);
  unresolved.sort(compareIdentity);

  return {
    validatorVersion: PROMETHEUS_RULE_QUERY_OFFSET_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    changes,
    unresolved,
  };
}
