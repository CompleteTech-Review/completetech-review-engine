export const HELM_CRONJOB_ACTIVE_WINDOW_LIMIT = 10_000;

export type HelmCronJobConcurrencyPolicy = 'Allow' | 'Forbid' | 'Replace';
export type HelmCronJobRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmCronJobSide = 'before' | 'after';
export type HelmCronJobEvidenceLevel = 'static_tool';

export interface HelmCronJobLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmCronJobDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly schedule?: unknown;
  readonly concurrencyPolicy?: unknown;
  readonly activeDeadlineSeconds?: unknown;
}

export interface HelmCronJobTemplate {
  readonly path: string;
  readonly documents: readonly HelmCronJobDocument[];
}

export interface HelmCronJobFixedInterval {
  readonly name: string;
  readonly namespace?: string;
  readonly schedule?: string;
  readonly intervalSeconds: unknown;
}

export interface HelmCronJobRender {
  readonly completeness: HelmCronJobRenderCompleteness;
  readonly templates: readonly HelmCronJobTemplate[];
  readonly fixedIntervals?: readonly HelmCronJobFixedInterval[];
}

export type HelmCronJobDiagnosticCode =
  | 'render-unavailable'
  | 'duplicate-cronjob'
  | 'invalid-concurrency-policy'
  | 'invalid-active-deadline'
  | 'missing-active-deadline'
  | 'missing-fixed-interval'
  | 'invalid-fixed-interval'
  | 'invalid-schedule'
  | 'interval-schedule-mismatch'
  | 'prior-state-unknown';

export interface HelmCronJobDiagnostic {
  readonly code: HelmCronJobDiagnosticCode;
  readonly side?: HelmCronJobSide;
  readonly name?: string;
  readonly namespace?: string;
  readonly location?: HelmCronJobLocation;
  readonly message: string;
  readonly evidenceLevel: HelmCronJobEvidenceLevel;
}

export type HelmCronJobOverlapReason =
  'deadline-exceeds-interval' | 'policy-changed-to-forbid' | 'cronjob-added';

export interface HelmCronJobOverlapFinding {
  readonly code: 'newly-introduced-overlap';
  readonly reason: HelmCronJobOverlapReason;
  readonly name: string;
  readonly namespace?: string;
  readonly before: {
    readonly concurrencyPolicy?: HelmCronJobConcurrencyPolicy;
    readonly activeDeadlineSeconds?: number;
    readonly intervalSeconds?: number;
  } | null;
  readonly after: {
    readonly concurrencyPolicy: 'Forbid';
    readonly activeDeadlineSeconds: number;
    readonly intervalSeconds: number;
  };
  readonly location: HelmCronJobLocation;
  readonly message: string;
  readonly evidenceLevel: HelmCronJobEvidenceLevel;
}

export type HelmCronJobSideStatus = 'overlap' | 'within-interval' | 'not-forbidden' | 'unknown';
export type HelmCronJobAssessmentStatus = HelmCronJobSideStatus | 'removed';

export interface HelmCronJobAssessment {
  readonly name: string;
  readonly namespace?: string;
  readonly status: HelmCronJobAssessmentStatus;
  readonly beforeStatus: HelmCronJobSideStatus | 'absent';
  readonly afterStatus: HelmCronJobSideStatus | 'absent';
  readonly evidenceLevel: HelmCronJobEvidenceLevel;
}

export interface HelmCronJobActiveWindowResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmCronJobOverlapFinding[];
  readonly assessments: readonly HelmCronJobAssessment[];
  readonly diagnostics: readonly HelmCronJobDiagnostic[];
  readonly evidenceCeiling: HelmCronJobEvidenceLevel;
}

const INVALID_INPUT = 'invalid normalized input';
const EVIDENCE_LEVEL: HelmCronJobEvidenceLevel = 'static_tool';
const POLICIES = new Set<string>(['Allow', 'Forbid', 'Replace']);
const COMPLETENESS_VALUES = new Set<string>(['complete', 'incomplete', 'failed']);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const fail = (): never => {
  throw new Error(INVALID_INPUT);
};
const cronJobKey = (namespace: string | undefined, name: string): string =>
  JSON.stringify([namespace ?? null, name]);

interface CollectedInterval {
  readonly name: string;
  readonly namespace?: string;
  readonly schedule?: string;
  readonly intervalSeconds: unknown;
}

interface CollectedCronJob {
  readonly key: string;
  readonly name: string;
  readonly namespace?: string;
  readonly location: HelmCronJobLocation;
  readonly schedule?: unknown;
  readonly concurrencyPolicy?: unknown;
  readonly activeDeadlineSeconds?: unknown;
}

interface EvaluatedSide {
  readonly key: string;
  readonly name: string;
  readonly namespace?: string;
  readonly location: HelmCronJobLocation;
  readonly status: HelmCronJobSideStatus;
  readonly concurrencyPolicy?: HelmCronJobConcurrencyPolicy;
  readonly activeDeadlineSeconds?: number;
  readonly intervalSeconds?: number;
}

function collectRender(
  render: HelmCronJobRender,
  side: HelmCronJobSide,
): {
  readonly completeness: HelmCronJobRenderCompleteness;
  readonly cronJobs: Map<string, CollectedCronJob>;
  readonly duplicates: Set<string>;
  readonly intervals: Map<string, CollectedInterval>;
  readonly diagnostics: HelmCronJobDiagnostic[];
} {
  if (
    !render ||
    !COMPLETENESS_VALUES.has(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > HELM_CRONJOB_ACTIVE_WINDOW_LIMIT
  )
    fail();

  const intervals = new Map<string, CollectedInterval>();
  if (render.fixedIntervals !== undefined) {
    if (
      !Array.isArray(render.fixedIntervals) ||
      render.fixedIntervals.length > HELM_CRONJOB_ACTIVE_WINDOW_LIMIT
    )
      fail();
    for (const entry of render.fixedIntervals) {
      if (
        !entry ||
        !identifier(entry.name) ||
        (entry.namespace !== undefined && !identifier(entry.namespace))
      )
        fail();
      const key = cronJobKey(entry.namespace, entry.name);
      if (intervals.has(key)) fail();
      intervals.set(key, {
        name: entry.name,
        ...(entry.namespace === undefined ? {} : { namespace: entry.namespace }),
        ...(entry.schedule === undefined ? {} : { schedule: entry.schedule }),
        intervalSeconds: entry.intervalSeconds,
      });
    }
  }

  let documentCount = 0;
  const documentKeys = new Set<string>();
  const cronJobs = new Map<string, CollectedCronJob>();
  const duplicates = new Set<string>();
  const diagnostics: HelmCronJobDiagnostic[] = [];

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) fail();
    documentCount += template.documents.length;
    if (documentCount > HELM_CRONJOB_ACTIVE_WINDOW_LIMIT) fail();
    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace))
      )
        fail();
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(docKey)) fail();
      documentKeys.add(docKey);

      if (document.apiVersion !== 'batch/v1' || document.kind !== 'CronJob') continue;

      const key = cronJobKey(document.namespace, document.name);
      const location: HelmCronJobLocation = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };
      if (cronJobs.has(key)) {
        duplicates.add(key);
        diagnostics.push({
          code: 'duplicate-cronjob',
          side,
          name: document.name,
          ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
          location,
          message: `Duplicate CronJob identity "${document.name}" found in ${side} render.`,
          evidenceLevel: EVIDENCE_LEVEL,
        });
        continue;
      }

      cronJobs.set(key, {
        key,
        name: document.name,
        ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
        location,
        schedule: document.schedule,
        concurrencyPolicy: document.concurrencyPolicy,
        activeDeadlineSeconds: document.activeDeadlineSeconds,
      });
    }
  }

  return { completeness: render.completeness, cronJobs, duplicates, intervals, diagnostics };
}

function evaluateCronJob(
  job: CollectedCronJob,
  side: HelmCronJobSide,
  isDuplicate: boolean,
  intervalEntry: CollectedInterval | undefined,
  diagnostics: HelmCronJobDiagnostic[],
): EvaluatedSide {
  const identityFields = {
    name: job.name,
    ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
    location: job.location,
  };

  if (isDuplicate) {
    return {
      key: job.key,
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      location: job.location,
      status: 'unknown',
    };
  }

  let policy: HelmCronJobConcurrencyPolicy;
  if (job.concurrencyPolicy === undefined) {
    policy = 'Allow';
  } else if (typeof job.concurrencyPolicy === 'string' && POLICIES.has(job.concurrencyPolicy)) {
    policy = job.concurrencyPolicy as HelmCronJobConcurrencyPolicy;
  } else {
    diagnostics.push({
      code: 'invalid-concurrency-policy',
      side,
      ...identityFields,
      message: `Invalid concurrencyPolicy on CronJob "${job.name}".`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    return {
      key: job.key,
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      location: job.location,
      status: 'unknown',
    };
  }

  let activeDeadlineSeconds: number | undefined;
  let deadlineInvalid = false;
  if (job.activeDeadlineSeconds !== undefined && job.activeDeadlineSeconds !== null) {
    if (isPositiveSafeInteger(job.activeDeadlineSeconds)) {
      activeDeadlineSeconds = job.activeDeadlineSeconds;
    } else {
      deadlineInvalid = true;
    }
  }

  let scheduleInvalid = false;
  let scheduleString: string | undefined;
  if (job.schedule !== undefined) {
    if (typeof job.schedule === 'string' && job.schedule.length > 0 && job.schedule.length <= 256) {
      scheduleString = job.schedule;
    } else {
      scheduleInvalid = true;
    }
  }

  let intervalSeconds: number | undefined;
  let intervalInvalid = false;
  let intervalMismatch = false;
  if (intervalEntry !== undefined) {
    if (
      intervalEntry.schedule !== undefined &&
      scheduleString !== undefined &&
      intervalEntry.schedule !== scheduleString
    ) {
      intervalMismatch = true;
    } else if (isPositiveSafeInteger(intervalEntry.intervalSeconds)) {
      intervalSeconds = intervalEntry.intervalSeconds;
    } else {
      intervalInvalid = true;
    }
  }

  if (policy !== 'Forbid') {
    return {
      key: job.key,
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      location: job.location,
      status: 'not-forbidden',
      concurrencyPolicy: policy,
      ...(activeDeadlineSeconds === undefined ? {} : { activeDeadlineSeconds }),
      ...(intervalSeconds === undefined ? {} : { intervalSeconds }),
    };
  }

  let unknown = false;
  if (scheduleInvalid) {
    diagnostics.push({
      code: 'invalid-schedule',
      side,
      ...identityFields,
      message: `Invalid schedule string on CronJob "${job.name}".`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  }
  if (deadlineInvalid) {
    diagnostics.push({
      code: 'invalid-active-deadline',
      side,
      ...identityFields,
      message: `Invalid activeDeadlineSeconds on CronJob "${job.name}"; expected a positive safe integer.`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  } else if (activeDeadlineSeconds === undefined) {
    diagnostics.push({
      code: 'missing-active-deadline',
      side,
      ...identityFields,
      message: `Missing activeDeadlineSeconds on CronJob "${job.name}"; overlap cannot be bounded statically.`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  }

  if (intervalMismatch) {
    diagnostics.push({
      code: 'interval-schedule-mismatch',
      side,
      ...identityFields,
      message: `Supplied fixed interval schedule does not match CronJob "${job.name}" schedule.`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  } else if (intervalInvalid) {
    diagnostics.push({
      code: 'invalid-fixed-interval',
      side,
      ...identityFields,
      message: `Invalid fixed interval for CronJob "${job.name}"; expected a positive safe integer.`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  } else if (intervalSeconds === undefined) {
    diagnostics.push({
      code: 'missing-fixed-interval',
      side,
      ...identityFields,
      message: `No trusted fixed interval supplied for CronJob "${job.name}"; schedule is not parsed.`,
      evidenceLevel: EVIDENCE_LEVEL,
    });
    unknown = true;
  }

  if (unknown) {
    return {
      key: job.key,
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      location: job.location,
      status: 'unknown',
      concurrencyPolicy: policy,
      ...(activeDeadlineSeconds === undefined ? {} : { activeDeadlineSeconds }),
      ...(intervalSeconds === undefined ? {} : { intervalSeconds }),
    };
  }

  const overlaps = activeDeadlineSeconds! > intervalSeconds!;
  return {
    key: job.key,
    name: job.name,
    ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
    location: job.location,
    status: overlaps ? 'overlap' : 'within-interval',
    concurrencyPolicy: policy,
    activeDeadlineSeconds: activeDeadlineSeconds!,
    intervalSeconds: intervalSeconds!,
  };
}

function compareByIdentity(
  a: { readonly namespace?: string; readonly name: string },
  b: { readonly namespace?: string; readonly name: string },
): number {
  return compareStrings(a.namespace ?? '', b.namespace ?? '') || compareStrings(a.name, b.name);
}

/**
 * Compares two complete normalized Helm renders for newly introduced CronJob
 * active-window overlaps while concurrencyPolicy is Forbid. Never parses cron
 * expressions or infers actual runtimes; findings describe a possible skipped
 * run only and are capped at static_tool.
 */
export function compareHelmCronJobActiveWindow(input: {
  readonly before: HelmCronJobRender;
  readonly after: HelmCronJobRender;
}): HelmCronJobActiveWindowResult {
  if (!input || !input.before || !input.after) fail();

  const before = collectRender(input.before, 'before');
  const after = collectRender(input.after, 'after');

  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    const diagnostics: HelmCronJobDiagnostic[] = [];
    if (before.completeness !== 'complete') {
      diagnostics.push({
        code: 'render-unavailable',
        side: 'before',
        message: `Render completeness is ${before.completeness}; comparison is inconclusive.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
    if (after.completeness !== 'complete') {
      diagnostics.push({
        code: 'render-unavailable',
        side: 'after',
        message: `Render completeness is ${after.completeness}; comparison is inconclusive.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
    return {
      status: 'inconclusive',
      findings: [],
      assessments: [],
      diagnostics,
      evidenceCeiling: EVIDENCE_LEVEL,
    };
  }

  const diagnostics: HelmCronJobDiagnostic[] = [...before.diagnostics, ...after.diagnostics];
  const beforeEvaluated = new Map<string, EvaluatedSide>();
  for (const job of before.cronJobs.values()) {
    beforeEvaluated.set(
      job.key,
      evaluateCronJob(
        job,
        'before',
        before.duplicates.has(job.key),
        before.intervals.get(job.key),
        diagnostics,
      ),
    );
  }
  const afterEvaluated = new Map<string, EvaluatedSide>();
  for (const job of after.cronJobs.values()) {
    afterEvaluated.set(
      job.key,
      evaluateCronJob(
        job,
        'after',
        after.duplicates.has(job.key),
        after.intervals.get(job.key),
        diagnostics,
      ),
    );
  }

  const allKeys = [...new Set([...beforeEvaluated.keys(), ...afterEvaluated.keys()])];
  const findings: HelmCronJobOverlapFinding[] = [];
  const assessments: HelmCronJobAssessment[] = [];

  for (const key of allKeys) {
    const prev = beforeEvaluated.get(key);
    const next = afterEvaluated.get(key);
    const ref = (next ?? prev)!;
    const identity = {
      name: ref.name,
      ...(ref.namespace === undefined ? {} : { namespace: ref.namespace }),
    };

    const beforeStatus = prev ? prev.status : 'absent';
    const afterStatus = next ? next.status : 'absent';

    if (!next) {
      assessments.push({
        ...identity,
        status: 'removed',
        beforeStatus,
        afterStatus,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (next.status === 'overlap' && prev?.status === 'unknown') {
      diagnostics.push({
        code: 'prior-state-unknown',
        side: 'before',
        ...identity,
        location: next.location,
        message: `Prior active window for CronJob "${next.name}" was unknown; cannot confirm overlap was newly introduced.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      assessments.push({
        ...identity,
        status: 'unknown',
        beforeStatus,
        afterStatus,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (next.status === 'overlap' && (!prev || prev.status !== 'overlap')) {
      const reason: HelmCronJobOverlapReason = !prev
        ? 'cronjob-added'
        : prev.status === 'not-forbidden'
          ? 'policy-changed-to-forbid'
          : 'deadline-exceeds-interval';
      findings.push({
        code: 'newly-introduced-overlap',
        reason,
        ...identity,
        before: prev
          ? {
              ...(prev.concurrencyPolicy === undefined
                ? {}
                : { concurrencyPolicy: prev.concurrencyPolicy }),
              ...(prev.activeDeadlineSeconds === undefined
                ? {}
                : { activeDeadlineSeconds: prev.activeDeadlineSeconds }),
              ...(prev.intervalSeconds === undefined
                ? {}
                : { intervalSeconds: prev.intervalSeconds }),
            }
          : null,
        after: {
          concurrencyPolicy: 'Forbid',
          activeDeadlineSeconds: next.activeDeadlineSeconds!,
          intervalSeconds: next.intervalSeconds!,
        },
        location: next.location,
        message: `Allowed active window (${next.activeDeadlineSeconds}s) exceeds fixed schedule interval (${next.intervalSeconds}s) while concurrencyPolicy is Forbid; a subsequent scheduled run may be skipped.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }

    assessments.push({
      ...identity,
      status: next.status,
      beforeStatus,
      afterStatus,
      evidenceLevel: EVIDENCE_LEVEL,
    });
  }

  findings.sort(compareByIdentity);
  assessments.sort(compareByIdentity);
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? '') ||
      compareStrings(a.side ?? '', b.side ?? '') ||
      compareStrings(a.location?.templatePath ?? '', b.location?.templatePath ?? '') ||
      (a.location?.documentIndex ?? -1) - (b.location?.documentIndex ?? -1),
  );

  return {
    status: 'complete',
    findings,
    assessments,
    diagnostics,
    evidenceCeiling: EVIDENCE_LEVEL,
  };
}
