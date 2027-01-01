import type { SpecialistResultStatus } from '@ctr/core';
import { CheckRunLifecycleError } from './check-run.js';

export interface AgentCheckRosterOptions {
  readonly enabled?: boolean;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly specialists: readonly {
    readonly agentId: string;
    readonly status: SpecialistResultStatus;
  }[];
}

export interface AgentCheckRosterSnapshot {
  readonly enabled: boolean;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly specialists: readonly {
    readonly agentId: string;
    readonly status: SpecialistResultStatus;
  }[];
}

/** Read caller controlled inputs once and validate a dense indexed roster. */
export function captureAgentCheckRoster(
  options: AgentCheckRosterOptions,
): AgentCheckRosterSnapshot {
  const enabled = options.enabled;
  const runId = options.runId;
  const headSha = options.headSha;
  const dashboardOrigin = options.dashboardOrigin;
  const inputSpecialists = options.specialists;

  if (enabled !== undefined && typeof enabled !== 'boolean') {
    throw new CheckRunLifecycleError('configuration', 'invalid per-agent check setting');
  }
  if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)) {
    throw new CheckRunLifecycleError('configuration', 'head SHA must be a full lowercase SHA');
  }
  if (!Array.isArray(inputSpecialists)) {
    throw new CheckRunLifecycleError('configuration', 'invalid specialists');
  }

  const specialists: { agentId: string; status: SpecialistResultStatus }[] = [];
  const seen = new Set<string>();
  const length = inputSpecialists.length;
  for (let index = 0; index < length; index += 1) {
    const specialist = inputSpecialists[index];
    const agentId = specialist?.agentId;
    const status = specialist?.status;
    if (
      !specialist ||
      typeof agentId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,100}$/.test(agentId) ||
      agentId === '.' ||
      agentId === '..' ||
      seen.has(agentId) ||
      !['completed', 'failed', 'missing', 'skipped'].includes(status)
    ) {
      throw new CheckRunLifecycleError('configuration', 'invalid or duplicate specialist');
    }
    seen.add(agentId);
    specialists.push(Object.freeze({ agentId, status }));
  }

  return Object.freeze({
    enabled: enabled === true,
    runId,
    headSha,
    dashboardOrigin,
    specialists: Object.freeze(specialists),
  });
}
