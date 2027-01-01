export const HELM_CRONJOB_OVERLAP_WINDOW_LIMIT = 10_000;

type Policy = 'Allow' | 'Forbid' | 'Replace';
type Side = 'before' | 'after';
type Source = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmCronJobOverlapWindowDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly schedule?: unknown;
  readonly concurrencyPolicy?: unknown;
  readonly activeDeadlineSeconds?: unknown;
}

export interface HelmCronJobOverlapWindowInterval {
  readonly name: string;
  readonly namespace?: string;
  readonly schedule?: string;
  readonly intervalSeconds: unknown;
}

export interface HelmCronJobOverlapWindowRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmCronJobOverlapWindowDocument[];
  }[];
  readonly fixedIntervals?: readonly HelmCronJobOverlapWindowInterval[];
}

interface SideValue {
  readonly policy: Policy;
  readonly deadlineSeconds?: number;
  readonly intervalSeconds?: number;
  readonly source: Source;
}

const LIMIT = HELM_CRONJOB_OVERLAP_WINDOW_LIMIT;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const keyOf = (value: { readonly name: string; readonly namespace?: string }) =>
  JSON.stringify([value.namespace ?? null, value.name]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function collect(render: HelmCronJobOverlapWindowRender) {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const jobs = new Map<string, { document: HelmCronJobOverlapWindowDocument; source: Source }>();
  const intervals = new Map<string, HelmCronJobOverlapWindowInterval>();
  const duplicates = new Set<string>();
  let count = 0;
  const coordinates = new Set<string>();
  for (const template of render.templates) {
    if (!template || !validPath(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    count += template.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !validId(document.apiVersion) ||
        !validId(document.kind) ||
        !validId(document.name) ||
        (document.namespace !== undefined && !validId(document.namespace))
      )
        throw new Error('invalid normalized input');
      const coordinate = JSON.stringify([template.path, document.documentIndex]);
      if (coordinates.has(coordinate)) throw new Error('invalid normalized input');
      coordinates.add(coordinate);
      if (document.apiVersion !== 'batch/v1' || document.kind !== 'CronJob') continue;
      const key = keyOf(document);
      if (jobs.has(key)) duplicates.add(key);
      else
        jobs.set(key, {
          document,
          source: { templatePath: template.path, documentIndex: document.documentIndex },
        });
    }
  }
  if (render.fixedIntervals !== undefined) {
    if (!Array.isArray(render.fixedIntervals) || render.fixedIntervals.length > LIMIT)
      throw new Error('invalid normalized input');
    for (const entry of render.fixedIntervals) {
      if (
        !entry ||
        !validId(entry.name) ||
        (entry.namespace !== undefined && !validId(entry.namespace))
      )
        throw new Error('invalid normalized input');
      const key = keyOf(entry);
      if (intervals.has(key)) throw new Error('invalid normalized input');
      intervals.set(key, entry);
    }
  }
  return { jobs, intervals, duplicates };
}

/** Compares configured CronJob overlap potential using only normalized renders and supplied fixed intervals. */
export function compareHelmCronJobOverlapWindow(input: {
  readonly before: HelmCronJobOverlapWindowRender;
  readonly after: HelmCronJobOverlapWindowRender;
}) {
  if (!input?.before || !input.after) throw new Error('invalid normalized input');
  const before = collect(input.before);
  const after = collect(input.after);
  const diagnostics: {
    code: string;
    side?: Side;
    name?: string;
    namespace?: string;
    evidenceLevel: 'static_tool';
  }[] = [];
  const emptyResult = () => ({
    schemaVersion: 'helm-cronjob-overlap-window/v1' as const,
    status: 'inconclusive' as const,
    findings: [],
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    if (input.before.completeness !== 'complete')
      diagnostics.push({
        code: 'render-unavailable',
        side: 'before',
        evidenceLevel: 'static_tool',
      });
    if (input.after.completeness !== 'complete')
      diagnostics.push({ code: 'render-unavailable', side: 'after', evidenceLevel: 'static_tool' });
    return emptyResult();
  }

  const evaluated = (render: typeof before, side: Side) => {
    const result = new Map<string, SideValue>();
    for (const [key, { document, source }] of render.jobs) {
      const identity = {
        name: document.name,
        ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
      };
      if (render.duplicates.has(key)) {
        diagnostics.push({
          code: 'duplicate-cronjob',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const policy =
        document.concurrencyPolicy === undefined ? 'Allow' : document.concurrencyPolicy;
      if (typeof policy !== 'string' || !['Allow', 'Forbid', 'Replace'].includes(policy)) {
        diagnostics.push({
          code: 'invalid-concurrency-policy',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const deadline = document.activeDeadlineSeconds;
      if (deadline !== undefined && deadline !== null && !validPositive(deadline)) {
        diagnostics.push({
          code: 'invalid-active-deadline',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const fixed = render.intervals.get(key);
      if (fixed && fixed.schedule !== undefined && fixed.schedule !== document.schedule) {
        diagnostics.push({
          code: 'interval-schedule-mismatch',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (fixed && !validPositive(fixed.intervalSeconds)) {
        diagnostics.push({
          code: 'invalid-fixed-interval',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (policy !== 'Allow') continue;
      if (deadline === undefined || deadline === null) {
        diagnostics.push({
          code: 'missing-active-deadline',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (!fixed) {
        diagnostics.push({
          code: 'missing-fixed-interval',
          side,
          ...identity,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      result.set(key, {
        policy,
        deadlineSeconds: deadline as number,
        intervalSeconds: fixed.intervalSeconds as number,
        source,
      });
    }
    return result;
  };
  const prior = evaluated(before, 'before');
  const current = evaluated(after, 'after');
  const findings = [] as {
    code: 'allow-overlap-window-increased';
    name: string;
    namespace?: string;
    before: {
      deadlineSeconds: number;
      intervalSeconds: number;
      maximumScheduledStarts: number;
    } | null;
    after: { deadlineSeconds: number; intervalSeconds: number; maximumScheduledStarts: number };
    deadlineDifferenceSeconds: number | null;
    intervalDifferenceSeconds: number | null;
    beforeSource: Source | null;
    afterSource: Source;
    evidenceLevel: 'static_tool';
  }[];
  for (const [key, next] of current) {
    const prev = prior.get(key);
    const job = after.jobs.get(key)!.document;
    const maxStarts = (v: SideValue) => Math.floor(v.deadlineSeconds! / v.intervalSeconds!) + 1;
    if (prev && maxStarts(next) <= maxStarts(prev)) continue;
    findings.push({
      code: 'allow-overlap-window-increased',
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      before: prev
        ? {
            deadlineSeconds: prev.deadlineSeconds!,
            intervalSeconds: prev.intervalSeconds!,
            maximumScheduledStarts: maxStarts(prev),
          }
        : null,
      after: {
        deadlineSeconds: next.deadlineSeconds!,
        intervalSeconds: next.intervalSeconds!,
        maximumScheduledStarts: maxStarts(next),
      },
      deadlineDifferenceSeconds: prev ? next.deadlineSeconds! - prev.deadlineSeconds! : null,
      intervalDifferenceSeconds: prev ? next.intervalSeconds! - prev.intervalSeconds! : null,
      beforeSource: prev?.source ?? null,
      afterSource: next.source,
      evidenceLevel: 'static_tool',
    });
  }
  findings.sort((a, b) => compare(a.namespace ?? '', b.namespace ?? '') || compare(a.name, b.name));
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare(a.namespace ?? '', b.namespace ?? '') ||
      compare(a.name ?? '', b.name ?? '') ||
      compare(a.side ?? '', b.side ?? ''),
  );
  return {
    schemaVersion: 'helm-cronjob-overlap-window/v1' as const,
    status: 'complete' as const,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
