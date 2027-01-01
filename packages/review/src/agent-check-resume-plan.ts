import type { SpecialistResultStatus } from '@ctr/core';
import { CheckConclusionSchema } from '@ctr/core';
import { CheckRunLifecycleError, dashboardRunUrl, type CheckRunRecord } from './check-run.js';
import { AGGREGATE_CHECK_NAME } from './publication-schema.js';

export interface AgentCheckResumePlanOptions {
  readonly enabled?: boolean;
  readonly inventoryComplete: true;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly specialists: readonly {
    readonly agentId: string;
    readonly status: SpecialistResultStatus;
  }[];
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
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean') {
    throw new CheckRunLifecycleError('configuration', 'invalid per-agent check setting');
  }
  if (options.inventoryComplete !== true || !Array.isArray(options.inventory)) {
    throw new CheckRunLifecycleError('configuration', 'complete check inventory is required');
  }
  if (typeof options.headSha !== 'string' || !/^[0-9a-f]{40}$/.test(options.headSha)) {
    throw new CheckRunLifecycleError('configuration', 'head SHA must be a full lowercase SHA');
  }
  if (!Array.isArray(options.specialists)) {
    throw new CheckRunLifecycleError('configuration', 'invalid specialists');
  }

  const detailsUrl = dashboardRunUrl(options.dashboardOrigin, options.runId);
  const roster = new Map<string, SpecialistResultStatus>();
  for (const specialist of options.specialists) {
    if (
      !specialist ||
      typeof specialist.agentId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,100}$/.test(specialist.agentId) ||
      specialist.agentId === '.' ||
      specialist.agentId === '..' ||
      roster.has(specialist.agentId) ||
      !['completed', 'failed', 'missing', 'skipped'].includes(specialist.status)
    ) {
      throw new CheckRunLifecycleError('configuration', 'invalid or duplicate specialist');
    }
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

  const observedByExternalId = new Map<string, CheckRunRecord[]>();
  const idOwners = new Map<number, Set<string>>();
  const hasValidCheckId = (check: CheckRunRecord | undefined): check is CheckRunRecord =>
    !!check && Number.isSafeInteger(check.id) && check.id > 0;
  const recordOwner = (check: CheckRunRecord | undefined, agentId: string): void => {
    if (!hasValidCheckId(check)) return;
    let owners = idOwners.get(check.id);
    if (!owners) {
      owners = new Set<string>();
      idOwners.set(check.id, owners);
    }
    owners.add(agentId);
  };
  const hasIdCollision = (check: CheckRunRecord | undefined): boolean =>
    hasValidCheckId(check) && (idOwners.get(check.id)?.size ?? 0) > 1;
  const lifecycleRank = (check: CheckRunRecord): number | undefined => {
    if (check.status === 'queued' && check.conclusion === null) return 0;
    if (check.status === 'in_progress' && check.conclusion === null) return 1;
    if (check.status === 'completed' && CheckConclusionSchema.safeParse(check.conclusion).success)
      return 2;
    return undefined;
  };

  if (options.enabled === true) {
    for (const check of options.inventory) {
      if (!check || typeof check.externalId !== 'string') continue;
      let entries = observedByExternalId.get(check.externalId);
      if (!entries) {
        entries = [];
        observedByExternalId.set(check.externalId, entries);
      }
      entries.push(check);
    }
    for (const [agentId, status] of roster) {
      if (status !== 'completed') continue;
      const externalId = `run:${options.runId}:agent:${agentId}`;
      for (const check of observedByExternalId.get(externalId) ?? []) {
        recordOwner(check, agentId);
      }
      recordOwner(confirmations.get(agentId), agentId);
    }
  }

  const confirmedAgentIds: string[] = [];
  const unresolvedAgentIds: string[] = [];
  const remainingSpecialists: { agentId: string; status: 'completed' }[] = [];

  for (const [agentId, status] of roster) {
    if (options.enabled !== true || status !== 'completed') continue;
    const expected = {
      name: `${AGGREGATE_CHECK_NAME} / ${agentId}`,
      headSha: options.headSha,
      externalId: `run:${options.runId}:agent:${agentId}`,
      detailsUrl,
    };
    const matchesExpected = (check: CheckRunRecord): boolean =>
      hasValidCheckId(check) &&
      check.name === expected.name &&
      check.headSha === expected.headSha &&
      check.externalId === expected.externalId &&
      check.detailsUrl === expected.detailsUrl;
    const observed = observedByExternalId.get(expected.externalId) ?? [];
    const prior = confirmations.get(agentId);

    if (
      observed.length > 1 ||
      (prior && !matchesExpected(prior)) ||
      (prior && lifecycleRank(prior) === undefined) ||
      hasIdCollision(prior) ||
      observed.some((check) => hasIdCollision(check) || lifecycleRank(check) === undefined)
    ) {
      unresolvedAgentIds.push(agentId);
      continue;
    }
    if (observed.length === 1) {
      const remote = observed[0]!;
      if (
        !matchesExpected(remote) ||
        (prior &&
          (prior.id !== remote.id ||
            lifecycleRank(remote)! < lifecycleRank(prior)! ||
            (prior.status === 'completed' &&
              remote.status === 'completed' &&
              prior.conclusion !== remote.conclusion)))
      ) {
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
