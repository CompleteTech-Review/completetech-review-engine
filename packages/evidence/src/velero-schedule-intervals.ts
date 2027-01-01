/** Offline review of caller-expanded Velero schedule instants in a bounded window. */
export const VELERO_SCHEDULE_INTERVALS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const OCCURRENCE_LIMIT = 10000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export interface VeleroScheduleIntervalsInput {
  readonly window: { readonly start: string; readonly end: string };
  readonly schedules: readonly VeleroScheduleIntervalInput[];
}

export interface VeleroScheduleIntervalInput {
  readonly namespace: string;
  readonly name: string;
  readonly paused: boolean;
  readonly expansion: 'complete' | 'incomplete' | 'missing';
  readonly maxGapSeconds: number;
  readonly occurrences: readonly { readonly at: string; readonly source: string }[];
}

export interface VeleroScheduleIntervalAssessment {
  readonly id: string;
  readonly namespace: string;
  readonly name: string;
  readonly status:
    | 'paused'
    | 'missing-expansion'
    | 'incomplete-expansion'
    | 'incomplete-window'
    | 'within-limit'
    | 'excessive-gap';
  readonly maximumGapSeconds: number;
  readonly largestGapSeconds?: number;
  readonly interval?: {
    readonly from: { readonly at: string; readonly source: string };
    readonly to: { readonly at: string; readonly source: string };
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleIntervalsReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_INTERVALS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly window: { readonly start: string; readonly end: string };
  readonly assessments: readonly VeleroScheduleIntervalAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Caller-expanded instants are configuration evidence only and do not establish backup execution, backup success, restore capability, or recovery point compliance.',
  'No cron expressions are parsed and no cluster, Velero API, storage system, or live system is contacted.',
  'The caller must authenticate schedule identity, expansion completeness, occurrence source identity, window bounds, paused status, and maximum gaps.',
  'All results are model_inferred; this check does not claim tool execution or runtime evidence.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function instant(value: unknown): number {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return fail();
  const milliseconds = Date.parse(value);
  const roundTrip = new Date(milliseconds).toISOString();
  const fraction = /\.(\d+)Z$/.exec(value)?.[1];
  const canonical = fraction ? value.replace(/\.(\d+)Z$/, `.${fraction.padEnd(3, '0')}Z`) : value;
  const validRoundTrip = fraction
    ? roundTrip === canonical
    : roundTrip.replace('.000Z', 'Z') === value;
  if (!Number.isFinite(milliseconds) || !validRoundTrip) return fail();
  return milliseconds;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface Observation {
  readonly at: string;
  readonly millis: number;
  readonly source: string;
}

/** Reviews gaps in bounded caller-expanded UTC occurrences; it does not evaluate cron. */
export function reviewVeleroScheduleIntervals(
  input: VeleroScheduleIntervalsInput,
): VeleroScheduleIntervalsReport {
  if (!record(input) || !record(input.window) || !dense(input.schedules)) fail();
  if (input.schedules.length > ITEM_LIMIT) fail();
  const start = instant(input.window.start);
  const end = instant(input.window.end);
  if (start >= end) fail();
  const seen = new Set<string>();
  let occurrenceCount = 0;
  const normalized = input.schedules
    .map((item) => {
      if (
        !record(item) ||
        typeof item.namespace !== 'string' ||
        !IDENTIFIER.test(item.namespace) ||
        typeof item.name !== 'string' ||
        !IDENTIFIER.test(item.name) ||
        typeof item.paused !== 'boolean' ||
        !['complete', 'incomplete', 'missing'].includes(item.expansion as string) ||
        !Number.isSafeInteger(item.maxGapSeconds) ||
        (item.maxGapSeconds as number) < 1 ||
        !dense(item.occurrences)
      )
        fail();
      const id = `${item.namespace}/${item.name}`;
      if (seen.has(id)) fail();
      seen.add(id);
      const occurrences: Observation[] = item.occurrences.map((entry) => {
        if (
          !record(entry) ||
          typeof entry.source !== 'string' ||
          !/^[A-Za-z0-9_./:-]{1,256}$/.test(entry.source)
        )
          fail();
        occurrenceCount += 1;
        if (occurrenceCount > OCCURRENCE_LIMIT) fail();
        const millis = instant(entry.at);
        return { at: new Date(millis).toISOString(), millis, source: entry.source };
      });
      occurrences.sort((a, b) => a.millis - b.millis || compareText(a.source, b.source));
      return {
        id,
        namespace: item.namespace,
        name: item.name,
        paused: item.paused,
        expansion: item.expansion as 'complete' | 'incomplete' | 'missing',
        maximumGapSeconds: item.maxGapSeconds as number,
        occurrences,
      };
    })
    .sort((a, b) => compareText(a.id, b.id));

  const assessments = normalized.map((schedule): VeleroScheduleIntervalAssessment => {
    const base = {
      id: schedule.id,
      namespace: schedule.namespace,
      name: schedule.name,
      maximumGapSeconds: schedule.maximumGapSeconds,
      evidenceLevel: 'model_inferred' as const,
    };
    if (schedule.paused) return { ...base, status: 'paused' };
    if (schedule.expansion === 'missing') return { ...base, status: 'missing-expansion' };
    if (schedule.expansion === 'incomplete') return { ...base, status: 'incomplete-expansion' };
    const occurrences = schedule.occurrences;
    if (!occurrences.some((o) => o.millis <= start) || !occurrences.some((o) => o.millis >= end))
      return { ...base, status: 'incomplete-window' };
    let largest: { from: Observation; to: Observation; gap: number } | undefined;
    for (let index = 1; index < occurrences.length; index += 1) {
      const from = occurrences[index - 1]!;
      const to = occurrences[index]!;
      if (to.millis < start || from.millis > end) continue;
      const gap = (to.millis - from.millis) / 1000;
      if (
        !largest ||
        gap > largest.gap ||
        (gap === largest.gap &&
          (compareText(from.at, largest.from.at) ||
            compareText(from.source, largest.from.source) ||
            compareText(to.source, largest.to.source)) < 0)
      )
        largest = { from, to, gap };
    }
    if (!largest) return { ...base, status: 'incomplete-window' };
    return {
      ...base,
      status: largest.gap > schedule.maximumGapSeconds ? 'excessive-gap' : 'within-limit',
      largestGapSeconds: largest.gap,
      interval: {
        from: { at: largest.from.at, source: largest.from.source },
        to: { at: largest.to.at, source: largest.to.source },
      },
    };
  });
  return {
    checkerVersion: VELERO_SCHEDULE_INTERVALS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    window: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
    assessments,
    limitations: [...LIMITATIONS],
  };
}
