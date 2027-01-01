import {
  projectPipelineRunHistory,
  type PipelineRunAttempt,
  type PipelineRunConclusion,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
  type PipelineRunStatus,
} from './pipeline-run-history.js';
import { unsafeCharacters } from './sarif.js';

export const PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_INVENTORIES = 200;
export const PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_EXPECTATIONS = 200;
export const PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_JOBS = 1000;
const MAX_IDENTIFIER_LENGTH = 256;

const JOB_STATUSES = new Set<PipelineRunStatus>([
  'queued',
  'in_progress',
  'waiting',
  'requested',
  'pending',
  'completed',
]);

const JOB_CONCLUSIONS = new Set<PipelineRunConclusion>([
  'success',
  'failure',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'neutral',
  'stale',
  'startup_failure',
]);

export type PipelineAttemptJobCoverageErrorReason =
  'invalid_input' | 'invalid_scope' | 'size_limit' | 'conflicting_duplicate';

export class PipelineAttemptJobCoverageError extends Error {
  constructor(readonly reason: PipelineAttemptJobCoverageErrorReason) {
    super(`Pipeline attempt job coverage ${reason}`);
    this.name = 'PipelineAttemptJobCoverageError';
  }
}

export type PipelineAttemptRerunScope = 'full' | 'scoped';

export type PipelineAttemptInventoryStatus = 'missing' | 'partial' | 'complete';

export type PipelineAttemptJobCoverageStatus =
  'missing' | 'missing_expectation' | 'incomplete' | 'absent_jobs' | 'pending' | 'covered';

/** Caller-normalized job record observed for an exact run attempt. */
export interface PipelineJobRecord extends PipelineRunScope {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly jobId: string;
  readonly status: PipelineRunStatus;
  readonly conclusion: PipelineRunConclusion | null;
}

/**
 * Caller-normalized inventory snapshot for one exact `(workflowId, runId, attempt)`.
 * `complete: true` states that the caller considers the job list exhaustive for that attempt.
 * `complete: false` marks the inventory as partial so missing expected jobs are classified as
 * unobserved rather than absent.
 */
export interface PipelineAttemptJobInventory extends PipelineRunScope {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly complete: boolean;
  readonly jobs: readonly PipelineJobRecord[];
}

/**
 * Independently supplied expected job identities for one exact `(workflowId, runId, attempt)`.
 * Expectations are never inferred from workflow YAML or live Actions calls.
 */
export interface PipelineAttemptExpectedJobs {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly rerunScope?: PipelineAttemptRerunScope;
  readonly jobIds: readonly string[];
}

export interface PipelineAttemptJobCoverageRequest {
  readonly scope: PipelineRunScope;
  readonly workflowIds: readonly string[];
  readonly runs: readonly PipelineRunHistoryRecord[];
  readonly runsTruncated?: boolean;
  readonly expectations: readonly PipelineAttemptExpectedJobs[];
  readonly inventories: readonly PipelineAttemptJobInventory[];
}

export interface PipelineObservedJob {
  readonly jobId: string;
  readonly status: PipelineRunStatus;
  readonly conclusion: PipelineRunConclusion | null;
}

export interface PipelineRunJobCoverageProjection {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly runState: 'pending' | 'completed';
  readonly runConclusion: PipelineRunConclusion | null;
  readonly latestAttempt: PipelineRunAttempt;
  readonly rerunScope: PipelineAttemptRerunScope | null;
  readonly expectationPresent: boolean;
  readonly inventoryStatus: PipelineAttemptInventoryStatus;
  readonly status: PipelineAttemptJobCoverageStatus;
  readonly expectedJobIds: readonly string[];
  readonly matchedJobs: readonly PipelineObservedJob[];
  /** Expected jobs confirmed missing from a complete inventory for the latest attempt. */
  readonly absentJobs: readonly string[];
  /** Expected jobs not observed because the latest attempt inventory is partial or missing. */
  readonly unobservedJobs: readonly string[];
  /** Observed jobs in the latest attempt inventory that were not in the expected set. */
  readonly unexpectedJobs: readonly PipelineObservedJob[];
}

export interface PipelineWorkflowJobCoverageProjection {
  readonly workflowId: string;
  readonly status: PipelineAttemptJobCoverageStatus;
  readonly runs: readonly PipelineRunJobCoverageProjection[];
}

export interface PipelineAttemptJobCoverageProjection {
  readonly status: PipelineAttemptJobCoverageStatus;
  readonly scope: PipelineRunScope;
  readonly history: PipelineRunHistoryProjection;
  readonly workflows: readonly PipelineWorkflowJobCoverageProjection[];
  readonly deduplicatedRunCount: number;
  readonly deduplicatedJobCount: number;
  readonly ignoredOtherHeadRunCount: number;
  readonly ignoredOtherHeadInventoryCount: number;
  readonly ignoredOtherHeadJobCount: number;
  readonly ignoredUnrelatedWorkflowRunCount: number;
  readonly ignoredUnrelatedWorkflowInventoryCount: number;
  readonly ignoredOlderAttemptInventoryCount: number;
  readonly ignoredOlderAttemptJobCount: number;
  readonly ignoredUnmatchedRunInventoryCount: number;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidHeadSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
}

function isValidIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    !unsafeCharacters(value)
  );
}

function parseScope(value: unknown): PipelineRunScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineAttemptJobCoverageError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  if (!isPositiveSafeInt(candidate.repositoryId) || !isValidHeadSha(candidate.headSha)) {
    throw new PipelineAttemptJobCoverageError('invalid_scope');
  }
  return Object.freeze({
    repositoryId: candidate.repositoryId,
    headSha: candidate.headSha,
  });
}

function parseStatusAndConclusion(
  status: unknown,
  conclusion: unknown,
): { status: PipelineRunStatus; conclusion: PipelineRunConclusion | null } {
  if (typeof status !== 'string' || !JOB_STATUSES.has(status as PipelineRunStatus)) {
    throw new PipelineAttemptJobCoverageError('invalid_input');
  }
  const typedStatus = status as PipelineRunStatus;
  if (typedStatus === 'completed') {
    if (
      typeof conclusion !== 'string' ||
      !JOB_CONCLUSIONS.has(conclusion as PipelineRunConclusion)
    ) {
      throw new PipelineAttemptJobCoverageError('invalid_input');
    }
    return { status: typedStatus, conclusion: conclusion as PipelineRunConclusion };
  }
  if (conclusion !== null) {
    throw new PipelineAttemptJobCoverageError('invalid_input');
  }
  return { status: typedStatus, conclusion: null };
}

function attemptKey(workflowId: string, runId: number, attempt: number): string {
  return `${workflowId}\0${runId}\0${attempt}`;
}

interface ParsedExpectation {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly rerunScope: PipelineAttemptRerunScope;
  readonly jobIds: readonly string[];
}

interface ParsedInventory {
  readonly workflowId: string;
  readonly runId: number;
  readonly attempt: number;
  readonly complete: boolean;
  readonly jobs: Map<string, PipelineObservedJob>;
}

function parseExpectations(rawExpectations: unknown): Map<string, ParsedExpectation> {
  if (!Array.isArray(rawExpectations)) {
    throw new PipelineAttemptJobCoverageError('invalid_input');
  }
  if (rawExpectations.length > PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_EXPECTATIONS) {
    throw new PipelineAttemptJobCoverageError('size_limit');
  }

  const byAttempt = new Map<string, ParsedExpectation>();
  const runWorkflow = new Map<number, string>();

  for (const raw of rawExpectations) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new PipelineAttemptJobCoverageError('invalid_input');
    }
    const candidate = raw as Record<string, unknown>;
    if (
      !isValidIdentifier(candidate.workflowId) ||
      !isPositiveSafeInt(candidate.runId) ||
      !isPositiveSafeInt(candidate.attempt) ||
      !Array.isArray(candidate.jobIds)
    ) {
      throw new PipelineAttemptJobCoverageError('invalid_input');
    }
    const rerunScope = candidate.rerunScope ?? 'full';
    if (rerunScope !== 'full' && rerunScope !== 'scoped') {
      throw new PipelineAttemptJobCoverageError('invalid_input');
    }
    if (candidate.jobIds.length > PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_JOBS) {
      throw new PipelineAttemptJobCoverageError('size_limit');
    }
    const existingWorkflow = runWorkflow.get(candidate.runId);
    if (existingWorkflow !== undefined && existingWorkflow !== candidate.workflowId) {
      throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
    }
    runWorkflow.set(candidate.runId, candidate.workflowId);

    const uniqueJobIds = new Set<string>();
    for (const jobId of candidate.jobIds) {
      if (!isValidIdentifier(jobId) || uniqueJobIds.has(jobId)) {
        throw new PipelineAttemptJobCoverageError('invalid_input');
      }
      uniqueJobIds.add(jobId);
    }

    const key = attemptKey(candidate.workflowId, candidate.runId, candidate.attempt);
    if (byAttempt.has(key)) {
      throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
    }
    byAttempt.set(key, {
      workflowId: candidate.workflowId,
      runId: candidate.runId,
      attempt: candidate.attempt,
      rerunScope,
      jobIds: Object.freeze([...uniqueJobIds].sort()),
    });
  }

  return byAttempt;
}

function classifyRunCoverage(
  runStatus: PipelineAttemptJobCoverageStatus[],
): PipelineAttemptJobCoverageStatus {
  if (runStatus.length === 0) {
    return 'missing';
  }
  if (runStatus.includes('absent_jobs')) {
    return 'absent_jobs';
  }
  if (runStatus.includes('missing_expectation')) {
    return 'missing_expectation';
  }
  if (runStatus.includes('incomplete')) {
    return 'incomplete';
  }
  if (runStatus.includes('pending')) {
    return 'pending';
  }
  return 'covered';
}

/**
 * Connects `projectPipelineRunHistory` with caller-normalized job inventories and
 * independently supplied expected job sets for each run's latest attempt.
 *
 * Jobs from older attempts, stale heads, or unrelated workflows are never used to
 * fill a gap in the latest attempt. This module does not infer expectations from
 * workflow YAML, make network calls, or call GitHub Actions.
 */
export function projectPipelineAttemptJobCoverage(
  request: PipelineAttemptJobCoverageRequest,
): PipelineAttemptJobCoverageProjection {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineAttemptJobCoverageError('invalid_input');
  }
  const scope = parseScope(request.scope);
  if (!Array.isArray(request.inventories)) {
    throw new PipelineAttemptJobCoverageError('invalid_input');
  }
  if (request.inventories.length > PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_INVENTORIES) {
    throw new PipelineAttemptJobCoverageError('size_limit');
  }

  const history = projectPipelineRunHistory({
    scope,
    workflowIds: request.workflowIds,
    records: request.runs,
    ...(request.runsTruncated !== undefined ? { truncated: request.runsTruncated } : {}),
  });

  const expectationsByAttempt = parseExpectations(request.expectations);
  const expectedWorkflows = new Set(history.workflows.map((workflow) => workflow.workflowId));

  const latestAttemptByRun = new Map<number, { workflowId: string; attempt: number }>();
  for (const workflow of history.workflows) {
    for (const run of workflow.runs) {
      latestAttemptByRun.set(run.runId, {
        workflowId: workflow.workflowId,
        attempt: run.latestAttempt.attempt,
      });
    }
  }

  let totalJobs = 0;
  let deduplicatedJobCount = 0;
  let ignoredOtherHeadInventoryCount = 0;
  let ignoredOtherHeadJobCount = 0;
  let ignoredUnrelatedWorkflowInventoryCount = 0;
  let ignoredOlderAttemptInventoryCount = 0;
  let ignoredOlderAttemptJobCount = 0;
  let ignoredUnmatchedRunInventoryCount = 0;

  const inventoryByAttempt = new Map<string, ParsedInventory>();
  const inventoryWorkflowByRun = new Map<number, string>();

  for (const rawInventory of request.inventories) {
    const inventoryScope = parseScope(rawInventory);
    if (inventoryScope.repositoryId !== scope.repositoryId) {
      throw new PipelineAttemptJobCoverageError('invalid_scope');
    }
    const candidate = rawInventory as unknown as Record<string, unknown>;
    if (
      !isValidIdentifier(candidate.workflowId) ||
      !isPositiveSafeInt(candidate.runId) ||
      !isPositiveSafeInt(candidate.attempt) ||
      typeof candidate.complete !== 'boolean' ||
      !Array.isArray(candidate.jobs)
    ) {
      throw new PipelineAttemptJobCoverageError('invalid_input');
    }

    totalJobs += candidate.jobs.length;
    if (totalJobs > PIPELINE_ATTEMPT_JOB_COVERAGE_MAX_JOBS) {
      throw new PipelineAttemptJobCoverageError('size_limit');
    }

    if (inventoryScope.headSha !== scope.headSha) {
      ignoredOtherHeadInventoryCount += 1;
      ignoredOtherHeadJobCount += candidate.jobs.length;
      continue;
    }
    if (!expectedWorkflows.has(candidate.workflowId)) {
      ignoredUnrelatedWorkflowInventoryCount += 1;
      continue;
    }

    const existingInventoryWorkflow = inventoryWorkflowByRun.get(candidate.runId);
    if (
      existingInventoryWorkflow !== undefined &&
      existingInventoryWorkflow !== candidate.workflowId
    ) {
      throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
    }
    inventoryWorkflowByRun.set(candidate.runId, candidate.workflowId);

    const latestRun = latestAttemptByRun.get(candidate.runId);
    if (!latestRun) {
      ignoredUnmatchedRunInventoryCount += 1;
      continue;
    }
    if (latestRun.workflowId !== candidate.workflowId) {
      throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
    }

    const key = attemptKey(candidate.workflowId, candidate.runId, candidate.attempt);
    if (inventoryByAttempt.has(key)) {
      throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
    }

    if (candidate.attempt < latestRun.attempt) {
      ignoredOlderAttemptInventoryCount += 1;
      ignoredOlderAttemptJobCount += candidate.jobs.length;
      continue;
    }

    const jobs = new Map<string, PipelineObservedJob>();
    for (const rawJob of candidate.jobs) {
      const jobScope = parseScope(rawJob);
      if (jobScope.repositoryId !== scope.repositoryId) {
        throw new PipelineAttemptJobCoverageError('invalid_scope');
      }
      const jobCandidate = rawJob as unknown as Record<string, unknown>;
      if (
        !isValidIdentifier(jobCandidate.workflowId) ||
        !isPositiveSafeInt(jobCandidate.runId) ||
        !isPositiveSafeInt(jobCandidate.attempt) ||
        !isValidIdentifier(jobCandidate.jobId)
      ) {
        throw new PipelineAttemptJobCoverageError('invalid_input');
      }
      const { status, conclusion } = parseStatusAndConclusion(
        jobCandidate.status,
        jobCandidate.conclusion,
      );
      if (
        jobCandidate.workflowId !== candidate.workflowId ||
        jobCandidate.runId !== candidate.runId ||
        jobCandidate.attempt !== candidate.attempt
      ) {
        throw new PipelineAttemptJobCoverageError('invalid_scope');
      }
      if (jobScope.headSha !== scope.headSha) {
        ignoredOtherHeadJobCount += 1;
        continue;
      }

      const existingJob = jobs.get(jobCandidate.jobId);
      if (existingJob) {
        if (existingJob.status !== status || existingJob.conclusion !== conclusion) {
          throw new PipelineAttemptJobCoverageError('conflicting_duplicate');
        }
        deduplicatedJobCount += 1;
        continue;
      }

      jobs.set(
        jobCandidate.jobId,
        Object.freeze({
          jobId: jobCandidate.jobId,
          status,
          conclusion,
        }),
      );
    }

    inventoryByAttempt.set(key, {
      workflowId: candidate.workflowId,
      runId: candidate.runId,
      attempt: candidate.attempt,
      complete: candidate.complete,
      jobs,
    });
  }

  const workflows: PipelineWorkflowJobCoverageProjection[] = history.workflows.map((workflow) => {
    const runs: PipelineRunJobCoverageProjection[] = workflow.runs.map((run) => {
      const key = attemptKey(workflow.workflowId, run.runId, run.latestAttempt.attempt);
      const expectation = expectationsByAttempt.get(key);
      const inventory = inventoryByAttempt.get(key);

      const inventoryStatus: PipelineAttemptInventoryStatus = !inventory
        ? 'missing'
        : inventory.complete
          ? 'complete'
          : 'partial';

      const expectedJobIds = expectation ? expectation.jobIds : Object.freeze([]);
      const expectedSet = new Set(expectedJobIds);

      const matchedJobs: PipelineObservedJob[] = [];
      const absentJobs: string[] = [];
      const unobservedJobs: string[] = [];

      if (expectation) {
        for (const jobId of expectedJobIds) {
          const observed = inventory?.jobs.get(jobId);
          if (observed) {
            matchedJobs.push(observed);
          } else if (inventoryStatus === 'complete') {
            absentJobs.push(jobId);
          } else {
            unobservedJobs.push(jobId);
          }
        }
      }

      const unexpectedJobs: PipelineObservedJob[] = inventory
        ? [...inventory.jobs.values()]
            .filter((job) => !expectedSet.has(job.jobId))
            .sort((left, right) => left.jobId.localeCompare(right.jobId))
        : [];

      const hasPendingJob =
        inventory !== undefined &&
        [...inventory.jobs.values()].some((job) => job.status !== 'completed');

      let status: PipelineAttemptJobCoverageStatus;
      if (!expectation) {
        status = 'missing_expectation';
      } else if (history.truncated || inventoryStatus !== 'complete') {
        status = 'incomplete';
      } else if (absentJobs.length > 0) {
        status = 'absent_jobs';
      } else if (run.state === 'pending' || hasPendingJob) {
        status = 'pending';
      } else {
        status = 'covered';
      }

      return Object.freeze({
        workflowId: workflow.workflowId,
        runId: run.runId,
        attempt: run.latestAttempt.attempt,
        runState: run.state,
        runConclusion: run.conclusion,
        latestAttempt: run.latestAttempt,
        rerunScope: expectation ? expectation.rerunScope : null,
        expectationPresent: expectation !== undefined,
        inventoryStatus,
        status,
        expectedJobIds,
        matchedJobs: Object.freeze(matchedJobs),
        absentJobs: Object.freeze(absentJobs),
        unobservedJobs: Object.freeze(unobservedJobs),
        unexpectedJobs: Object.freeze(unexpectedJobs),
      });
    });

    const workflowStatus =
      history.truncated && runs.length === 0
        ? 'incomplete'
        : classifyRunCoverage(runs.map((run) => run.status));

    return Object.freeze({
      workflowId: workflow.workflowId,
      status: workflowStatus,
      runs: Object.freeze(runs),
    });
  });

  let status: PipelineAttemptJobCoverageStatus;
  if (history.status === 'missing') {
    status = 'missing';
  } else if (history.status === 'incomplete') {
    status = 'incomplete';
  } else {
    status = classifyRunCoverage(workflows.map((workflow) => workflow.status));
  }

  return Object.freeze({
    status,
    scope,
    history,
    workflows: Object.freeze(workflows),
    deduplicatedRunCount: history.deduplicatedCount,
    deduplicatedJobCount,
    ignoredOtherHeadRunCount: history.ignoredOtherHeadCount,
    ignoredOtherHeadInventoryCount,
    ignoredOtherHeadJobCount,
    ignoredUnrelatedWorkflowRunCount: history.ignoredUnrelatedWorkflowCount,
    ignoredUnrelatedWorkflowInventoryCount,
    ignoredOlderAttemptInventoryCount,
    ignoredOlderAttemptJobCount,
    ignoredUnmatchedRunInventoryCount,
  });
}
