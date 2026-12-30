import type { SpecialistResultStatus } from '@ctr/core';
import { CheckRunLifecycleError, dashboardRunUrl, type CheckRunRecord } from './check-run.js';
import { AGGREGATE_CHECK_NAME } from './publication-schema.js';

export interface PerAgentCheckCreateRequest {
  readonly name: string;
  readonly head_sha: string;
  readonly status: 'queued';
  readonly external_id: string;
  readonly details_url: string;
}

export interface PerAgentCheckWriter {
  create(request: PerAgentCheckCreateRequest, signal?: AbortSignal): Promise<CheckRunRecord>;
}

export interface PerAgentCheckOptions {
  readonly enabled?: boolean;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly specialists: readonly {
    readonly agentId: string;
    readonly status: SpecialistResultStatus;
  }[];
}

export interface CreatedAgentCheck {
  readonly agentId: string;
  readonly check: CheckRunRecord;
}

/** Create queued checks for completed specialist executions. The caller owns durable
 * send intent, reconciliation and any subsequent lifecycle updates. A failed or
 * mismatched create is uncertain and must not be retried without reconciliation. */
export function createPerAgentChecks(writer: PerAgentCheckWriter, options: PerAgentCheckOptions) {
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean') {
    throw new CheckRunLifecycleError('configuration', 'invalid per-agent check setting');
  }
  if (typeof options.headSha !== 'string' || !/^[0-9a-f]{40}$/.test(options.headSha)) {
    throw new CheckRunLifecycleError('configuration', 'head SHA must be a full lowercase SHA');
  }
  const detailsUrl = dashboardRunUrl(options.dashboardOrigin, options.runId);
  if (!Array.isArray(options.specialists)) {
    throw new CheckRunLifecycleError('configuration', 'invalid specialists');
  }
  const seen = new Set<string>();
  const requests: { agentId: string; request: PerAgentCheckCreateRequest }[] = [];
  for (const specialist of options.specialists) {
    if (
      !specialist ||
      typeof specialist.agentId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,100}$/.test(specialist.agentId) ||
      specialist.agentId === '.' ||
      specialist.agentId === '..' ||
      seen.has(specialist.agentId) ||
      !['completed', 'failed', 'missing', 'skipped'].includes(specialist.status)
    ) {
      throw new CheckRunLifecycleError('configuration', 'invalid or duplicate specialist');
    }
    seen.add(specialist.agentId);
    if (options.enabled === true && specialist.status === 'completed') {
      requests.push({
        agentId: specialist.agentId,
        request: {
          name: `${AGGREGATE_CHECK_NAME} / ${specialist.agentId}`,
          head_sha: options.headSha,
          status: 'queued',
          external_id: `run:${options.runId}:agent:${specialist.agentId}`,
          details_url: detailsUrl,
        },
      });
    }
  }
  let attempted = false;
  let uncertainAgentId: string | undefined;
  const created: CreatedAgentCheck[] = [];
  const confirmedCheckIds = new Set<number>();
  const snapshot = (entry: CreatedAgentCheck): CreatedAgentCheck =>
    Object.freeze({
      agentId: entry.agentId,
      check: Object.freeze({
        id: entry.check.id,
        name: entry.check.name,
        headSha: entry.check.headSha,
        externalId: entry.check.externalId,
        status: entry.check.status,
        conclusion: entry.check.conclusion,
        detailsUrl: entry.check.detailsUrl,
      }),
    });
  const exposeCreated = (): readonly CreatedAgentCheck[] => Object.freeze(created.map(snapshot));
  return {
    get created(): readonly CreatedAgentCheck[] {
      return exposeCreated();
    },
    get uncertainAgentId(): string | undefined {
      return uncertainAgentId;
    },
    async create(signal?: AbortSignal): Promise<readonly CreatedAgentCheck[]> {
      if (attempted)
        throw new CheckRunLifecycleError(
          'transition',
          'creation already attempted; reconcile before retry',
        );
      attempted = true;
      for (const { agentId, request } of requests) {
        signal?.throwIfAborted();
        uncertainAgentId = agentId;
        const check = await writer.create(request, signal);
        if (
          !check ||
          !Number.isSafeInteger(check.id) ||
          check.id <= 0 ||
          check.name !== request.name ||
          check.headSha !== request.head_sha ||
          check.externalId !== request.external_id ||
          check.status !== 'queued' ||
          check.conclusion !== null ||
          check.detailsUrl !== request.details_url
        ) {
          throw new CheckRunLifecycleError(
            'response',
            'per-agent check response does not match request',
          );
        }
        if (confirmedCheckIds.has(check.id)) {
          throw new CheckRunLifecycleError(
            'response',
            'per-agent check response reuses a confirmed check ID',
          );
        }
        const confirmed = snapshot({ agentId, check });
        confirmedCheckIds.add(confirmed.check.id);
        created.push(confirmed);
        uncertainAgentId = undefined;
      }
      return exposeCreated();
    },
  };
}
