import {
  CheckConclusionSchema,
  type CheckConclusion,
  type SpecialistResultStatus,
} from '@ctr/core';
import {
  assertCheckRunTransition,
  CheckRunLifecycleError,
  dashboardRunUrl,
  type CheckRunOutput,
  type CheckRunRecord,
  type CheckRunStatus,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from './check-run.js';
import type { CreatedAgentCheck } from './per-agent-check.js';
import { AGGREGATE_CHECK_NAME, BoundedCheckOutputSchema } from './publication-schema.js';

const SHA = /^[0-9a-f]{40}$/;
const AGENT_ID = /^[A-Za-z0-9._-]{1,100}$/;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export type AgentCheckProgressWriter = Pick<CheckRunWriter, 'get' | 'update'>;

export interface AgentCheckProgressOptions {
  readonly enabled?: boolean;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly specialist: Readonly<{
    readonly agentId: string;
    readonly status: SpecialistResultStatus;
  }>;
  readonly receipt: CreatedAgentCheck;
  readonly now?: () => Date;
}

export interface AgentCheckCompletionPayload {
  readonly conclusion: CheckConclusion;
  readonly output: CheckRunOutput;
}

export interface AgentCheckProgress {
  readonly status: CheckRunStatus | 'update_uncertain';
  readonly checkRunId: number;
  readonly agentId: string;
  readonly detailsUrl: string;
  start(signal?: AbortSignal): Promise<CheckRunRecord>;
  complete(payload: AgentCheckCompletionPayload, signal?: AbortSignal): Promise<CheckRunRecord>;
}

function snapshotRecord(record: CheckRunRecord): CheckRunRecord {
  return Object.freeze({
    id: record.id,
    name: record.name,
    headSha: record.headSha,
    externalId: record.externalId,
    status: record.status,
    conclusion: record.conclusion,
    detailsUrl: record.detailsUrl,
  });
}

/**
 * Advance a confirmed queued optional specialist check through `in_progress` and
 * `completed` using the existing check-run writer interface.
 *
 * Requires explicit enablement and a completed specialist result. Before each
 * update, reads the check back and verifies run, agent, check ID, name, URL,
 * head SHA, status and conclusion. After a failed or mismatched update write,
 * this instance stops without retrying because the remote may have accepted it.
 */
export function createAgentCheckProgress(
  writer: AgentCheckProgressWriter,
  options: AgentCheckProgressOptions,
): AgentCheckProgress {
  if (options.enabled !== true) {
    throw new CheckRunLifecycleError(
      'configuration',
      'per-agent check progress requires explicit enablement',
    );
  }
  if (typeof options.headSha !== 'string' || !SHA.test(options.headSha)) {
    throw new CheckRunLifecycleError('configuration', 'head SHA must be a full lowercase SHA');
  }
  const runId = options.runId;
  const headSha = options.headSha;
  const detailsUrl = dashboardRunUrl(options.dashboardOrigin, runId);
  const specialist = options.specialist;
  if (
    !specialist ||
    typeof specialist.agentId !== 'string' ||
    !AGENT_ID.test(specialist.agentId) ||
    specialist.agentId === '.' ||
    specialist.agentId === '..' ||
    specialist.status !== 'completed'
  ) {
    throw new CheckRunLifecycleError(
      'configuration',
      'per-agent check progress requires a completed specialist with a valid agent ID',
    );
  }
  const agentId = specialist.agentId;
  const expectedName = `${AGGREGATE_CHECK_NAME} / ${agentId}`;
  const expectedExternalId = `run:${runId}:agent:${agentId}`;
  const receipt = options.receipt;
  if (
    !receipt ||
    receipt.agentId !== agentId ||
    !receipt.check ||
    !Number.isSafeInteger(receipt.check.id) ||
    receipt.check.id <= 0 ||
    receipt.check.name !== expectedName ||
    receipt.check.headSha !== headSha ||
    receipt.check.externalId !== expectedExternalId ||
    receipt.check.detailsUrl !== detailsUrl ||
    receipt.check.status !== 'queued' ||
    receipt.check.conclusion !== null
  ) {
    throw new CheckRunLifecycleError(
      'configuration',
      'per-agent check receipt does not match the confirmed queued specialist check',
    );
  }
  const checkRunId = receipt.check.id;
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

  function verify(
    record: CheckRunRecord,
    expectedStatus: CheckRunStatus,
    expectedConclusion: CheckConclusion | null,
  ): CheckRunRecord {
    if (
      !record ||
      !Number.isSafeInteger(record.id) ||
      record.id !== checkRunId ||
      record.name !== expectedName ||
      record.headSha !== headSha ||
      record.externalId !== expectedExternalId ||
      record.status !== expectedStatus ||
      record.detailsUrl !== detailsUrl ||
      record.conclusion !== expectedConclusion
    ) {
      throw new CheckRunLifecycleError(
        'response',
        `per-agent check response does not match ${expectedStatus}`,
      );
    }
    return snapshotRecord(record);
  }

  let status: CheckRunStatus | 'update_uncertain' = 'queued';
  let busy = false;

  async function step(
    to: 'in_progress' | 'completed',
    buildRequest: () => CheckRunUpdateRequest,
    signal: AbortSignal | undefined,
  ): Promise<CheckRunRecord> {
    if (busy) {
      throw new CheckRunLifecycleError('transition', 'a per-agent check update is in flight');
    }
    if (status === 'update_uncertain') {
      throw new CheckRunLifecycleError(
        'transition',
        'per-agent check update requires reconciliation',
      );
    }
    assertCheckRunTransition(status, to);
    busy = true;
    try {
      const request = buildRequest();
      signal?.throwIfAborted();
      verify(await writer.get(checkRunId, signal), status, null);
      signal?.throwIfAborted();
      try {
        const response = await writer.update(checkRunId, request, signal);
        const conclusion = request.status === 'completed' ? request.conclusion : null;
        const confirmed = verify(response, to, conclusion);
        status = to;
        return confirmed;
      } catch (error) {
        status = 'update_uncertain';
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
    checkRunId,
    agentId,
    detailsUrl,
    start(signal) {
      return step(
        'in_progress',
        () => ({
          status: 'in_progress',
          started_at: timestamp(),
          details_url: detailsUrl,
        }),
        signal,
      );
    },
    complete(payload, signal) {
      const parsedConclusion = CheckConclusionSchema.safeParse(payload?.conclusion);
      const parsedOutput = BoundedCheckOutputSchema.safeParse(payload?.output);
      if (!parsedConclusion.success || !parsedOutput.success) {
        return Promise.reject(
          new CheckRunLifecycleError(
            'configuration',
            'per-agent check completion requires a valid conclusion and bounded output',
          ),
        );
      }
      const conclusion = parsedConclusion.data;
      const output: CheckRunOutput = {
        title: parsedOutput.data.title,
        summary: parsedOutput.data.summary,
        text: parsedOutput.data.text,
      };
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
      );
    },
  };
}
