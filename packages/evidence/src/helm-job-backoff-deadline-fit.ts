import {
  checkHelmJobCompletionTargets,
  type HelmJobCompletionTargetDocument,
  type HelmJobRenderCompleteness,
} from './helm-job-completion-targets.js';

export interface HelmJobBackoffDocument extends HelmJobCompletionTargetDocument {
  readonly restartPolicy?: string;
  readonly backoffLimit?: number;
  readonly backoffLimitPerIndex?: number;
  readonly maxFailedIndexes?: number;
  readonly activeDeadlineSeconds?: number | null;
  /** Minimum duration of each preceding attempt, optionally including the final one. */
  readonly minimumAttemptSeconds?: readonly number[];
  /** Minimum delay after each preceding attempt. */
  readonly minimumDelaySeconds?: readonly number[];
}

export interface HelmJobBackoffRender {
  readonly chartName: string;
  readonly renderContext: string;
  readonly completeness: HelmJobRenderCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmJobBackoffDocument[];
  }[];
}

const MAX_RETRIES = 10_000;
const MAX_TIMINGS = 100_000;
const evidenceLevel = 'static_tool' as const;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0;
const key = (name: string, namespace?: string) => JSON.stringify([namespace ?? null, name]);

function validateBudget(job: HelmJobBackoffDocument, remaining: number): number {
  const { backoffLimit, activeDeadlineSeconds, minimumAttemptSeconds, minimumDelaySeconds } = job;
  if (
    (job.restartPolicy !== undefined && !identifier(job.restartPolicy)) ||
    (backoffLimit !== undefined && (!nonnegative(backoffLimit) || backoffLimit > MAX_RETRIES)) ||
    (activeDeadlineSeconds !== undefined &&
      activeDeadlineSeconds !== null &&
      (!Number.isSafeInteger(activeDeadlineSeconds) || activeDeadlineSeconds <= 0)) ||
    (job.backoffLimitPerIndex !== undefined && !nonnegative(job.backoffLimitPerIndex)) ||
    (job.maxFailedIndexes !== undefined && !nonnegative(job.maxFailedIndexes))
  )
    throw new Error('invalid normalized input');

  for (const [values, limit] of [
    [minimumAttemptSeconds, MAX_RETRIES + 1],
    [minimumDelaySeconds, MAX_RETRIES],
  ] as const) {
    if (values === undefined) continue;
    if (!Array.isArray(values) || values.length > remaining || values.length > limit)
      throw new Error('invalid normalized input');
    remaining -= values.length;
    for (const value of values) {
      if (!nonnegative(value)) throw new Error('invalid normalized input');
    }
  }
  return remaining;
}

function indexRender(render: HelmJobBackoffRender) {
  if (!identifier(render?.chartName) || !identifier(render.renderContext))
    throw new Error('invalid normalized input');
  // Reuse the Job inventory's bounds, unique locations and identities, and stable order.
  const targets = checkHelmJobCompletionTargets(render);
  const documents = new Map<string, HelmJobBackoffDocument>();
  let remaining = MAX_TIMINGS;
  for (const template of render.templates) {
    for (const job of template.documents) {
      remaining = validateBudget(job, remaining);
      documents.set(key(job.name, job.namespace), job);
    }
  }
  return new Map(
    targets.observations.map(({ job, namespace, templatePath, documentIndex }) => {
      const id = key(job, namespace);
      return [id, { document: documents.get(id)!, source: { templatePath, documentIndex } }];
    }),
  );
}

type Fit =
  | {
      status: 'unknown';
      reason:
        | 'suspended'
        | 'unsupported-mode'
        | 'unsupported-counts'
        | 'unsupported-restart-policy'
        | 'missing-backoff-limit'
        | 'missing-deadline'
        | 'incomplete-timings';
    }
  | ({ allowedAttempts: number; activeDeadlineSeconds: number } & (
      | { status: 'fits' }
      | { status: 'unreachable'; firstUnreachableAttempt: number; earliestStartSeconds: string }
    ));

function assess(job: HelmJobBackoffDocument): Fit {
  if (job.suspend) return { status: 'unknown', reason: 'suspended' };
  if (
    (job.completionMode !== undefined && job.completionMode !== 'NonIndexed') ||
    job.backoffLimitPerIndex !== undefined ||
    job.maxFailedIndexes !== undefined
  )
    return { status: 'unknown', reason: 'unsupported-mode' };
  if (job.completions !== 1 || job.parallelism !== 1)
    return { status: 'unknown', reason: 'unsupported-counts' };
  if (job.restartPolicy !== 'Never')
    return { status: 'unknown', reason: 'unsupported-restart-policy' };

  const { backoffLimit, activeDeadlineSeconds, minimumAttemptSeconds, minimumDelaySeconds } = job;
  if (backoffLimit === undefined) return { status: 'unknown', reason: 'missing-backoff-limit' };
  if (activeDeadlineSeconds === undefined || activeDeadlineSeconds === null)
    return { status: 'unknown', reason: 'missing-deadline' };
  const allowedAttempts = backoffLimit + 1;
  if (
    !minimumAttemptSeconds ||
    minimumAttemptSeconds.length < backoffLimit ||
    minimumAttemptSeconds.length > allowedAttempts ||
    minimumDelaySeconds?.length !== backoffLimit
  )
    return { status: 'unknown', reason: 'incomplete-timings' };

  // Attempt one starts at zero. Only earlier attempts and the gaps before a retry count.
  const deadline = BigInt(activeDeadlineSeconds);
  let start = 0n;
  for (let i = 0; i < backoffLimit; i++) {
    start += BigInt(minimumAttemptSeconds[i]!) + BigInt(minimumDelaySeconds[i]!);
    if (start >= deadline) {
      return {
        status: 'unreachable',
        allowedAttempts,
        activeDeadlineSeconds,
        firstUnreachableAttempt: i + 2,
        earliestStartSeconds: start.toString(),
      };
    }
  }
  return { status: 'fits', allowedAttempts, activeDeadlineSeconds };
}

function firstNewlyUnreachable(before: Fit, after: Fit): number | undefined {
  if (before.status === 'unknown' || after.status !== 'unreachable') return undefined;
  // Unreachable attempts form a suffix of each budget. Skip any overlap with the old suffix.
  if (before.status === 'fits' || after.firstUnreachableAttempt < before.firstUnreachableAttempt)
    return after.firstUnreachableAttempt;
  const first = Math.max(after.firstUnreachableAttempt, before.allowedAttempts + 1);
  return first <= after.allowedAttempts ? first : undefined;
}

/** Compares lower bounds on start times for retained Jobs in comparable offline renders. */
export function compareHelmJobBackoffDeadlineFit(input: {
  readonly before: HelmJobBackoffRender;
  readonly after: HelmJobBackoffRender;
}) {
  const before = indexRender(input?.before);
  const after = indexRender(input.after);
  const unavailable = (code: 'render-unavailable' | 'incomparable-render-context') => ({
    observations: [],
    findings: [],
    diagnostics: [{ code, evidenceLevel }],
    evidenceCeiling: evidenceLevel,
  });
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return unavailable('render-unavailable');
  if (
    input.before.chartName !== input.after.chartName ||
    input.before.renderContext !== input.after.renderContext
  )
    return unavailable('incomparable-render-context');

  const observations = [];
  const findings = [];
  for (const [id, target] of after) {
    const prior = before.get(id);
    if (!prior) continue;
    const { apiVersion, kind, name, namespace } = target.document;
    const resource = {
      apiVersion,
      kind,
      name,
      ...(namespace === undefined ? {} : { namespace }),
      beforeSource: prior.source,
      afterSource: target.source,
      evidenceLevel,
    };
    const previous = assess(prior.document);
    const current = assess(target.document);
    observations.push({ ...resource, before: previous, after: current });
    const firstNewlyUnreachableAttempt = firstNewlyUnreachable(previous, current);
    if (firstNewlyUnreachableAttempt !== undefined)
      findings.push({
        ...resource,
        code: 'newly-unreachable-attempt' as const,
        firstNewlyUnreachableAttempt,
      });
  }
  return { observations, findings, diagnostics: [], evidenceCeiling: evidenceLevel };
}
