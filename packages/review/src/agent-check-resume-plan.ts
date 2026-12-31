import type { SpecialistResultStatus } from '@ctr/core';
import { CheckRunLifecycleError, dashboardRunUrl, type CheckRunRecord } from './check-run.js';
import { captureAgentCheckRoster, type AgentCheckRosterOptions } from './agent-check-roster.js';
import { AGGREGATE_CHECK_NAME } from './publication-schema.js';

export interface AgentCheckResumePlanOptions extends AgentCheckRosterOptions {
  readonly inventoryComplete: true;
  readonly uncertainAgentId?: string;
  readonly priorConfirmations?: readonly {
    readonly agentId: string;
    readonly check: CheckRunRecord;
  }[];
  readonly inventory: readonly CheckRunRecord[];
}

export interface AgentCheckResumePlan {
  readonly confirmedAgentIds: readonly string[];
  readonly unresolvedAgentIds: readonly string[];
  readonly remainingSpecialists: readonly {
    readonly agentId: string;
    readonly status: 'completed';
  }[];
}

/** Reconcile prior per-agent create evidence before exposing a safe remainder. */
export function planAgentCheckResume(options: AgentCheckResumePlanOptions): AgentCheckResumePlan {
  const rosterSnapshot = captureAgentCheckRoster(options);
  if (options.inventoryComplete !== true || !Array.isArray(options.inventory)) {
    throw new CheckRunLifecycleError('configuration', 'complete check inventory is required');
  }
  const { enabled, runId, headSha } = rosterSnapshot;
  const detailsUrl = dashboardRunUrl(rosterSnapshot.dashboardOrigin, runId);
  const roster = new Map<string, SpecialistResultStatus>();
  for (const specialist of rosterSnapshot.specialists) {
    roster.set(specialist.agentId, specialist.status);
  }
  if (options.uncertainAgentId !== undefined && !roster.has(options.uncertainAgentId)) {
    throw new CheckRunLifecycleError('configuration', 'uncertain agent is outside the roster');
  }

  const confirmations = new Map<string, CheckRunRecord>();
  for (const confirmation of options.priorConfirmations ?? []) {
    if (
      !confirmation ||
      !roster.has(confirmation.agentId) ||
      confirmations.has(confirmation.agentId)
    ) {
      throw new CheckRunLifecycleError('configuration', 'invalid prior check confirmations');
    }
    confirmations.set(confirmation.agentId, confirmation.check);
  }

  const confirmedAgentIds: string[] = [];
  const unresolvedAgentIds: string[] = [];
  const remainingSpecialists: { agentId: string; status: 'completed' }[] = [];

  for (const [agentId, status] of roster) {
    if (!enabled || status !== 'completed') continue;
    const expected = {
      name: `${AGGREGATE_CHECK_NAME} / ${agentId}`,
      headSha,
      externalId: `run:${runId}:agent:${agentId}`,
      detailsUrl,
    };
    const matchesExpected = (check: CheckRunRecord): boolean =>
      !!check &&
      Number.isSafeInteger(check.id) &&
      check.id > 0 &&
      check.name === expected.name &&
      check.headSha === expected.headSha &&
      check.externalId === expected.externalId &&
      check.detailsUrl === expected.detailsUrl;
    const observed = options.inventory.filter((check) => check?.externalId === expected.externalId);
    const prior = confirmations.get(agentId);

    if (observed.length > 1 || (prior && !matchesExpected(prior))) {
      unresolvedAgentIds.push(agentId);
      continue;
    }
    if (observed.length === 1) {
      const remote = observed[0]!;
      if (!matchesExpected(remote) || (prior && prior.id !== remote.id)) {
        unresolvedAgentIds.push(agentId);
      } else {
        confirmedAgentIds.push(agentId);
      }
      continue;
    }
    if (prior) {
      confirmedAgentIds.push(agentId);
      continue;
    }
    if (options.uncertainAgentId === agentId) {
      unresolvedAgentIds.push(agentId);
      continue;
    }
    remainingSpecialists.push({ agentId, status: 'completed' });
  }

  return Object.freeze({
    confirmedAgentIds: Object.freeze(confirmedAgentIds),
    unresolvedAgentIds: Object.freeze(unresolvedAgentIds),
    remainingSpecialists: Object.freeze(remainingSpecialists.map((entry) => Object.freeze(entry))),
  });
}
