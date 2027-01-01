import { presentReviewQuote, type CheckConclusion, type ReviewUnitCalculationV1 } from '@ctr/core';
import { boundCheckOutputText } from './check-output-bounds.js';
import {
  AGGREGATE_CHECK_NAME,
  BoundedCheckOutputSchema,
  ComposedCheckSchema,
} from './publication-schema.js';
export { AGGREGATE_CHECK_NAME } from './publication-schema.js';

export type CheckRunStatus = 'queued' | 'in_progress' | 'completed';

const ORDER: Readonly<Record<CheckRunStatus, number>> = {
  queued: 0,
  in_progress: 1,
  completed: 2,
};

export class CheckRunLifecycleError extends Error {
  constructor(
    readonly reason: 'transition' | 'configuration' | 'response',
    message: string,
  ) {
    super(message);
    this.name = 'CheckRunLifecycleError';
  }
}

/**
 * Reject any transition other than exactly one step forward:
 * `queued` -> `in_progress` -> `completed`. A completed check is terminal.
 */
export function assertCheckRunTransition(from: CheckRunStatus, to: CheckRunStatus): void {
  if (ORDER[to] !== ORDER[from] + 1) {
    throw new CheckRunLifecycleError('transition', `check run cannot move from ${from} to ${to}`);
  }
}

const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SHA = /^[0-9a-f]{40}$/;
const MAX_URL_LENGTH = 2048;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/**
 * Build the dashboard run page URL attached to the check as `details_url`.
 *
 * `dashboardOrigin` is the deployment's own HTTPS origin (no path, query, fragment or
 * credentials). The run page lives at `/dashboard/runs/<runId>`.
 */
export function dashboardRunUrl(dashboardOrigin: string, runId: string): string {
  let origin: URL;
  try {
    origin = new URL(dashboardOrigin);
  } catch {
    throw new CheckRunLifecycleError('configuration', 'dashboard origin is not a URL');
  }
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/' ||
    origin.origin !== dashboardOrigin.replace(/\/$/, '')
  ) {
    throw new CheckRunLifecycleError(
      'configuration',
      'dashboard origin must be a bare https origin',
    );
  }
  if (typeof runId !== 'string' || !RUN_ID.test(runId) || runId === '.' || runId === '..') {
    throw new CheckRunLifecycleError('configuration', 'run id is not a safe path segment');
  }
  const url = `${origin.origin}/dashboard/runs/${runId}`;
  if (url.length > MAX_URL_LENGTH) {
    throw new CheckRunLifecycleError('configuration', 'details URL is too long');
  }
  return url;
}

export interface CheckRunOutput {
  readonly title: string;
  readonly summary: string;
  readonly text: string;
}

/** Compatible with `@ctr/github-app`'s `CheckRunAnnotation`. */
export type CheckRunAnnotation = Readonly<{
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'notice' | 'warning' | 'failure';
  message: string;
}>;

export type CheckRunCreateRequest = Readonly<{
  name: typeof AGGREGATE_CHECK_NAME;
  head_sha: string;
  status: 'queued';
  external_id: string;
  details_url: string;
  output?: CheckRunOutput;
}>;

/** Pre-run quote bound to the exact run, head SHA and caller-supplied automatic line limit. */
export interface QueuedReviewEstimate {
  readonly runId: string;
  readonly headSha: string;
  readonly quote: ReviewUnitCalculationV1;
  readonly maxChangedLinesAuto: number;
}

export type CheckRunUpdateRequest =
  | Readonly<{ status: 'in_progress'; started_at: string; details_url: string }>
  | Readonly<{
      status: 'completed';
      conclusion: CheckConclusion;
      completed_at: string;
      details_url: string;
      output: CheckRunOutput;
    }>;

/** The fields of a check run the lifecycle trusts after the writer validated them. */
export interface CheckRunRecord {
  readonly id: number;
  readonly name: string;
  readonly headSha: string;
  readonly externalId: string;
  readonly status: CheckRunStatus;
  readonly conclusion: string | null;
  readonly detailsUrl: string;
}

/** Transport seam; `@ctr/github-app`'s check-run client satisfies it. */
export interface CheckRunWriter {
  create(request: CheckRunCreateRequest, signal?: AbortSignal): Promise<CheckRunRecord>;
  get(id: number, signal?: AbortSignal): Promise<CheckRunRecord>;
  update(id: number, request: CheckRunUpdateRequest, signal?: AbortSignal): Promise<CheckRunRecord>;
  appendAnnotations?(
    id: number,
    output: CheckRunOutput,
    annotations: readonly CheckRunAnnotation[],
    signal?: AbortSignal,
    expectedCheck?: Readonly<{
      id: number;
      headSha: string;
      name: string;
      externalId: string;
      detailsUrl: string;
      status: 'in_progress';
    }>,
  ): Promise<void>;
}

export interface AggregateCheckOptions {
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  /** Resume a check already created for this run, for example after a worker restart. */
  readonly existing?: Readonly<{ id: number; status: CheckRunStatus }>;
  /** Optional estimate rendered into the initial queued check output. */
  readonly queuedEstimate?: QueuedReviewEstimate;
  readonly now?: () => Date;
}

/** The completed check the consolidated composer renders. */
export interface ComposedCheck {
  readonly name: typeof AGGREGATE_CHECK_NAME;
  readonly head_sha: string;
  readonly status: 'completed';
  readonly conclusion: CheckConclusion;
  readonly output: CheckRunOutput;
}

export interface AggregateCheckLifecycle {
  readonly status: CheckRunStatus | 'unstarted' | 'create_uncertain' | 'update_uncertain';
  readonly checkRunId: number | undefined;
  readonly detailsUrl: string;
  queue(signal?: AbortSignal): Promise<CheckRunRecord>;
  start(signal?: AbortSignal): Promise<CheckRunRecord>;
  complete(
    payload: Readonly<{
      runId: string;
      check: ComposedCheck;
      annotations?: readonly CheckRunAnnotation[];
    }>,
    signal?: AbortSignal,
  ): Promise<CheckRunRecord>;
}

/**
 * Drive the one aggregate check for a run through queued, in_progress and completed.
 *
 * Check the existing run's identity and last accepted status before each update.
 * After a failed write or an invalid write response, this instance stops sending
 * writes because GitHub may have accepted the request. The caller owns durable send
 * intent and reconciliation across restarts and must supply only reconciled state.
 */
function validateQueuedEstimate(
  estimate: QueuedReviewEstimate,
  runId: string,
  headSha: string,
): CheckRunOutput {
  if (!estimate || typeof estimate !== 'object') {
    throw new CheckRunLifecycleError('configuration', 'queued review estimate must be an object');
  }
  if (estimate.runId !== runId || estimate.headSha !== headSha) {
    throw new CheckRunLifecycleError(
      'configuration',
      'queued review estimate does not match the run and head',
    );
  }
  const quote = estimate.quote;
  if (!quote || typeof quote !== 'object') {
    throw new CheckRunLifecycleError('configuration', 'queued review quote must be an object');
  }
  const snapshot: ReviewUnitCalculationV1 = {
    formulaVersion: quote.formulaVersion,
    additions: quote.additions,
    deletions: quote.deletions,
    presetDepthFactor: quote.presetDepthFactor,
    reviewUnits: quote.reviewUnits,
  };
  let output: CheckRunOutput;
  try {
    output = presentReviewQuote(snapshot, estimate.maxChangedLinesAuto);
  } catch (error) {
    throw new CheckRunLifecycleError(
      'configuration',
      error instanceof Error ? error.message : 'queued review estimate is invalid',
    );
  }
  return Object.freeze({
    title: output.title,
    summary: output.summary,
    text: output.text,
  });
}

export function createAggregateCheckLifecycle(
  writer: CheckRunWriter,
  options: AggregateCheckOptions,
): AggregateCheckLifecycle {
  if (typeof options.headSha !== 'string' || !SHA.test(options.headSha)) {
    throw new CheckRunLifecycleError('configuration', 'head SHA must be a full lowercase SHA');
  }
  const runId = options.runId;
  const detailsUrl = dashboardRunUrl(options.dashboardOrigin, runId);
  const headSha = options.headSha;
  const externalId = `run:${runId}`;
  const queuedOutput =
    options.queuedEstimate === undefined
      ? undefined
      : validateQueuedEstimate(options.queuedEstimate, runId, headSha);
  const now = options.now ?? (() => new Date());
  function timestamp(): string {
    let value: string;
    try {
      value = now().toISOString();
    } catch {
      throw new CheckRunLifecycleError('configuration', 'clock did not return a valid timestamp');
    }
    if (!TIMESTAMP.test(value)) {
      throw new CheckRunLifecycleError('configuration', 'clock did not return a valid timestamp');
    }
    return value;
  }
  let status: CheckRunStatus | 'unstarted' | 'create_uncertain' | 'update_uncertain' = 'unstarted';
  let checkRunId: number | undefined;
  if (options.existing) {
    if (!Number.isSafeInteger(options.existing.id) || options.existing.id <= 0) {
      throw new CheckRunLifecycleError('configuration', 'existing check run id is invalid');
    }
    if (
      typeof options.existing.status !== 'string' ||
      !Object.hasOwn(ORDER, options.existing.status)
    ) {
      throw new CheckRunLifecycleError('configuration', 'existing check run status is invalid');
    }
    checkRunId = options.existing.id;
    status = options.existing.status;
  }
  let busy = false;

  function verify(
    record: CheckRunRecord,
    expected: CheckRunStatus,
    id: number | undefined,
    conclusion: CheckConclusion | null,
  ): CheckRunRecord {
    if (
      !record ||
      !Number.isSafeInteger(record.id) ||
      record.id <= 0 ||
      (id !== undefined && record.id !== id) ||
      record.name !== AGGREGATE_CHECK_NAME ||
      record.headSha !== headSha ||
      record.externalId !== externalId ||
      record.status !== expected ||
      record.detailsUrl !== detailsUrl ||
      record.conclusion !== conclusion
    ) {
      throw new CheckRunLifecycleError('response', `check run response does not match ${expected}`);
    }
    return record;
  }

  async function step(
    to: CheckRunStatus,
    buildRequest: () => CheckRunCreateRequest | CheckRunUpdateRequest,
    signal: AbortSignal | undefined,
    annotations: readonly CheckRunAnnotation[] = [],
  ): Promise<CheckRunRecord> {
    if (busy) throw new CheckRunLifecycleError('transition', 'a check run step is in flight');
    if (status === 'create_uncertain') {
      throw new CheckRunLifecycleError('transition', 'check run creation requires reconciliation');
    }
    if (status === 'update_uncertain') {
      throw new CheckRunLifecycleError('transition', 'check run update requires reconciliation');
    }
    if (status === 'unstarted') {
      if (to !== 'queued') {
        throw new CheckRunLifecycleError(
          'transition',
          `check run cannot move from unstarted to ${to}`,
        );
      }
    } else {
      assertCheckRunTransition(status, to);
    }
    busy = true;
    try {
      const request = buildRequest();
      if (
        request.status === 'completed' &&
        annotations.length > 0 &&
        typeof writer.appendAnnotations !== 'function'
      ) {
        throw new CheckRunLifecycleError(
          'configuration',
          'writer does not support appending annotations',
        );
      }
      signal?.throwIfAborted();
      let verifiedRecord: CheckRunRecord | undefined;
      if (status !== 'unstarted') {
        const id = checkRunId!;
        verifiedRecord = verify(await writer.get(id, signal), status, id, null);
        signal?.throwIfAborted();
      }
      try {
        let response: CheckRunRecord;
        if (request.status === 'queued') {
          response = await writer.create(request, signal);
        } else {
          if (request.status === 'completed' && annotations.length > 0) {
            await writer.appendAnnotations!(
              checkRunId!,
              { ...request.output },
              annotations,
              signal,
              {
                id: verifiedRecord!.id,
                headSha: verifiedRecord!.headSha,
                name: verifiedRecord!.name,
                externalId: verifiedRecord!.externalId,
                detailsUrl: verifiedRecord!.detailsUrl,
                status: 'in_progress',
              },
            );
            signal?.throwIfAborted();
          }
          response = await writer.update(checkRunId!, request, signal);
        }
        const conclusion = request.status === 'completed' ? request.conclusion : null;
        const record = verify(response, to, checkRunId, conclusion);
        checkRunId = record.id;
        status = to;
        return record;
      } catch (error) {
        status = to === 'queued' ? 'create_uncertain' : 'update_uncertain';
        throw error;
      }
    } finally {
      busy = false;
    }
  }

  return {
    get status() {
      return status;
    },
    get checkRunId() {
      return checkRunId;
    },
    detailsUrl,
    queue(signal) {
      return step(
        'queued',
        () => ({
          name: AGGREGATE_CHECK_NAME,
          head_sha: headSha,
          status: 'queued',
          external_id: externalId,
          details_url: detailsUrl,
          ...(queuedOutput === undefined ? {} : { output: { ...queuedOutput } }),
        }),
        signal,
      );
    },
    start(signal) {
      return step(
        'in_progress',
        () => ({ status: 'in_progress', started_at: timestamp(), details_url: detailsUrl }),
        signal,
      );
    },
    complete(payload, signal) {
      const parsedCheck = ComposedCheckSchema.safeParse(payload?.check);
      const check = parsedCheck.success ? parsedCheck.data : undefined;
      if (
        payload?.runId !== runId ||
        !check ||
        check.name !== AGGREGATE_CHECK_NAME ||
        check.status !== 'completed' ||
        check.head_sha !== headSha
      ) {
        return Promise.reject(
          new CheckRunLifecycleError('configuration', 'composed check does not match the run'),
        );
      }
      let inputAnnotations: readonly CheckRunAnnotation[] | undefined;
      try {
        inputAnnotations = payload?.annotations;
      } catch {
        return Promise.reject(
          new CheckRunLifecycleError('configuration', 'annotations could not be read'),
        );
      }
      if (inputAnnotations !== undefined && !Array.isArray(inputAnnotations)) {
        return Promise.reject(
          new CheckRunLifecycleError('configuration', 'annotations must be an array'),
        );
      }
      const annotations: CheckRunAnnotation[] = [];
      try {
        if (inputAnnotations !== undefined) {
          for (const annotation of inputAnnotations) {
            if (!annotation || typeof annotation !== 'object') {
              return Promise.reject(
                new CheckRunLifecycleError('configuration', 'annotation entry must be an object'),
              );
            }
            const snapshot = {
              path: annotation.path,
              start_line: annotation.start_line,
              end_line: annotation.end_line,
              annotation_level: annotation.annotation_level,
              message: annotation.message,
            };
            if (
              typeof snapshot.path !== 'string' ||
              snapshot.path.length === 0 ||
              !Number.isSafeInteger(snapshot.start_line) ||
              snapshot.start_line <= 0 ||
              !Number.isSafeInteger(snapshot.end_line) ||
              snapshot.end_line < snapshot.start_line ||
              !['notice', 'warning', 'failure'].includes(snapshot.annotation_level) ||
              typeof snapshot.message !== 'string' ||
              snapshot.message.length === 0
            ) {
              return Promise.reject(
                new CheckRunLifecycleError('configuration', 'annotation entry is invalid'),
              );
            }
            annotations.push(snapshot);
          }
        }
      } catch {
        return Promise.reject(
          new CheckRunLifecycleError('configuration', 'annotations could not be snapshotted'),
        );
      }
      const output = {
        title: check.output.title,
        summary: boundCheckOutputText(check.output.summary),
        text: boundCheckOutputText(check.output.text),
      };
      BoundedCheckOutputSchema.parse(output);
      const conclusion = check.conclusion;
      return step(
        'completed',
        () => ({
          status: 'completed',
          conclusion,
          completed_at: timestamp(),
          details_url: detailsUrl,
          output,
        }),
        signal,
        annotations,
      );
    },
  };
}
