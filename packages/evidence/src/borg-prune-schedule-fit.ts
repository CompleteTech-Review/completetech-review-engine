/** Offline estimate of daily Borg retention bucket fit from caller-normalized plans. */
export const BORG_PRUNE_SCHEDULE_FIT_VERSION = '1.0.0';

const GROUP_LIMIT = 500;
const INSTANT_LIMIT = 10000;
const WINDOW_DAY_LIMIT = 3660;
const SOURCE_LIMIT = 10000;

export interface BorgPruneScheduleSource {
  readonly file: string;
  readonly line: number;
}

export interface BorgPlannedArchiveInstant {
  /** Explicit ISO-8601 instant with a UTC designator or numeric offset. */
  readonly instant: string;
  /** Calendar day resolved by the caller in the intended local timezone. */
  readonly localDay: string;
  readonly source: BorgPruneScheduleSource;
}

export interface BorgPruneScheduleGroup {
  /** Independent archive group identity. */
  readonly groupId: string;
  readonly dailyKeepCount: number;
  readonly planned: readonly BorgPlannedArchiveInstant[];
}

export interface BorgPruneScheduleFitInput {
  readonly window: { readonly startDay: string; readonly endDay: string };
  readonly requiredDailyBuckets: number;
  readonly groups: readonly BorgPruneScheduleGroup[];
}

export type BorgPruneScheduleFitStatus = 'sufficient' | 'insufficient';

export interface BorgPruneScheduleGroupAssessment {
  readonly groupId: string;
  readonly windowStartDay: string;
  readonly windowEndDay: string;
  readonly windowDayCount: number;
  readonly requiredDailyBuckets: number;
  readonly dailyKeepCount: number;
  readonly scheduledDayCount: number;
  readonly attainableDailyBuckets: number;
  readonly missingDays: readonly string[];
  readonly scheduleStatus: BorgPruneScheduleFitStatus;
  readonly keepCountStatus: BorgPruneScheduleFitStatus;
  readonly status: BorgPruneScheduleFitStatus;
  readonly sources: readonly BorgPruneScheduleSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgPruneScheduleFitReport {
  readonly checkerVersion: typeof BORG_PRUNE_SCHEDULE_FIT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly window: { readonly startDay: string; readonly endDay: string };
  readonly requiredDailyBuckets: number;
  readonly assessments: readonly BorgPruneScheduleGroupAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This estimates daily bucket capacity from declared planned instants and caller-resolved local days; it does not inspect actual Borg archives or execute a schedule.',
  'Each archive group is assessed independently, and multiple planned creations on one local day count as one daily bucket.',
  'The result does not establish archive creation, pruning behavior, archive contents, or successful restores.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(value);
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isInstant(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value)
  )
    return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && isDay(value.slice(0, 10));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function enumerateDays(startDay: string, endDay: string): string[] {
  const start = Date.parse(`${startDay}T00:00:00.000Z`);
  const end = Date.parse(`${endDay}T00:00:00.000Z`);
  const count = (end - start) / 86400000 + 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > WINDOW_DAY_LIMIT) fail();
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86400000).toISOString().slice(0, 10),
  );
}

function sourceKey(source: BorgPruneScheduleSource): string {
  return `${source.file}\0${source.line}`;
}

/** Compare declared schedule capacity with an explicit daily bucket objective. */
export function reviewBorgPruneScheduleFit(
  input: BorgPruneScheduleFitInput,
): BorgPruneScheduleFitReport {
  if (!isRecord(input) || !isRecord(input.window)) fail();
  if (!isDay(input.window.startDay) || !isDay(input.window.endDay)) fail();
  const days = enumerateDays(input.window.startDay, input.window.endDay);
  if (
    !Number.isSafeInteger(input.requiredDailyBuckets) ||
    input.requiredDailyBuckets < 1 ||
    input.requiredDailyBuckets > WINDOW_DAY_LIMIT
  )
    fail();
  if (!isDenseArray(input.groups) || input.groups.length < 1 || input.groups.length > GROUP_LIMIT)
    fail();

  const seenGroups = new Set<string>();
  let totalInstants = 0;
  let sourceCount = 0;
  const assessments: BorgPruneScheduleGroupAssessment[] = [];
  for (const rawGroup of input.groups) {
    if (!isRecord(rawGroup) || !isIdentifier(rawGroup.groupId)) fail();
    if (seenGroups.has(rawGroup.groupId)) fail();
    seenGroups.add(rawGroup.groupId);
    if (
      !Number.isSafeInteger(rawGroup.dailyKeepCount) ||
      rawGroup.dailyKeepCount < 0 ||
      rawGroup.dailyKeepCount > WINDOW_DAY_LIMIT
    )
      fail();
    if (!isDenseArray(rawGroup.planned) || rawGroup.planned.length > INSTANT_LIMIT) fail();
    totalInstants += rawGroup.planned.length;
    if (totalInstants > INSTANT_LIMIT) fail();

    const scheduledDays = new Set<string>();
    const sources = new Map<string, BorgPruneScheduleSource>();
    for (const rawPlan of rawGroup.planned) {
      if (!isRecord(rawPlan) || !isInstant(rawPlan.instant) || !isDay(rawPlan.localDay)) fail();
      if (
        !isRecord(rawPlan.source) ||
        typeof rawPlan.source.file !== 'string' ||
        !/^[A-Za-z0-9_./-]{1,256}$/.test(rawPlan.source.file) ||
        !Number.isSafeInteger(rawPlan.source.line) ||
        rawPlan.source.line < 1
      )
        fail();
      sourceCount += 1;
      if (sourceCount > SOURCE_LIMIT) fail();
      if (rawPlan.localDay >= input.window.startDay && rawPlan.localDay <= input.window.endDay) {
        scheduledDays.add(rawPlan.localDay);
        const source = { file: rawPlan.source.file, line: rawPlan.source.line as number };
        sources.set(sourceKey(source), source);
      }
    }
    const missingDays = days.filter((day) => !scheduledDays.has(day));
    const scheduledDayCount = scheduledDays.size;
    const attainableDailyBuckets = Math.min(scheduledDayCount, rawGroup.dailyKeepCount as number);
    const scheduleStatus =
      scheduledDayCount >= input.requiredDailyBuckets ? 'sufficient' : 'insufficient';
    const keepCountStatus =
      rawGroup.dailyKeepCount >= input.requiredDailyBuckets ? 'sufficient' : 'insufficient';
    assessments.push({
      groupId: rawGroup.groupId,
      windowStartDay: input.window.startDay,
      windowEndDay: input.window.endDay,
      windowDayCount: days.length,
      requiredDailyBuckets: input.requiredDailyBuckets,
      dailyKeepCount: rawGroup.dailyKeepCount as number,
      scheduledDayCount,
      attainableDailyBuckets,
      missingDays,
      scheduleStatus,
      keepCountStatus,
      status:
        scheduleStatus === 'sufficient' && keepCountStatus === 'sufficient'
          ? 'sufficient'
          : 'insufficient',
      sources: [...sources.values()].sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
      evidenceLevel: 'model_inferred',
    });
  }
  assessments.sort((a, b) => compareText(a.groupId, b.groupId));

  return {
    checkerVersion: BORG_PRUNE_SCHEDULE_FIT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    window: { startDay: input.window.startDay, endDay: input.window.endDay },
    requiredDailyBuckets: input.requiredDailyBuckets,
    assessments,
    limitations: [...LIMITATIONS],
  };
}
