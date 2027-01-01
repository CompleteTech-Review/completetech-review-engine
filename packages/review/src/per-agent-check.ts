import { CheckRunLifecycleError, dashboardRunUrl, type CheckRunRecord } from './check-run.js';
import { captureAgentCheckRoster, type AgentCheckRosterOptions } from './agent-check-roster.js';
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

export type PerAgentCheckOptions = AgentCheckRosterOptions;

export interface CreatedAgentCheck {
  readonly agentId: string;
  readonly check: CheckRunRecord;
}

/** Create queued checks for completed specialist executions. The caller owns durable
 * send intent, reconciliation and any subsequent lifecycle updates. A failed or
 * mismatched create is uncertain and must not be retried without reconciliation. */
export function createPerAgentChecks(writer: PerAgentCheckWriter, options: PerAgentCheckOptions) {
  const roster = captureAgentCheckRoster(options);
  const detailsUrl = dashboardRunUrl(roster.dashboardOrigin, roster.runId);
  const requests: { agentId: string; request: PerAgentCheckCreateRequest }[] = [];
  for (const specialist of roster.specialists) {
    if (roster.enabled && specialist.status === 'completed') {
      requests.push({
        agentId: specialist.agentId,
        request: {
          name: `${AGGREGATE_CHECK_NAME} / ${specialist.agentId}`,
          head_sha: roster.headSha,
          status: 'queued',
          external_id: `run:${roster.runId}:agent:${specialist.agentId}`,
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
