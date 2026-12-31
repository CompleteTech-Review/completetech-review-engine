import { describe, expect, it } from 'vitest';
import {
  CheckRunLifecycleError,
  createPerAgentChecks,
  renderDryRunPayload,
  runMockReview,
  type PerAgentCheckCreateRequest,
} from '../src/index.js';

const dashboardOrigin = 'https://app.example.test';

function sorted<T>(items: readonly T[], key: (item: T) => string): string[] {
  return items.map(key).sort();
}

describe('per-agent preview and writer parity', () => {
  it('matches queued requests from the full workflow roster across runs and settings', async () => {
    const makeRun = (pullRequestNumber: number, headSha: string) =>
      runMockReview({
        tenantId: 'tenant',
        repository: 'example/repo',
        pullRequestNumber,
        headSha,
        files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
        policyLayers: [
          { scope: 'repository', version: '1', values: { mandatoryAgents: ['required-absent'] } },
        ],
        specialists: [
          { agentId: 'completed-optional', status: 'completed' },
          { agentId: 'completed-required', status: 'completed' },
          { agentId: 'failed', status: 'failed' },
          { agentId: 'skipped', status: 'skipped' },
        ],
      });

    const runs = [await makeRun(41, 'a'.repeat(40)), await makeRun(42, 'b'.repeat(40))];

    for (const result of runs) {
      const roster = result.workflowState.specialistResults.map(({ agentId, status }) => ({
        agentId,
        status,
      }));
      expect(roster).toContainEqual({ agentId: 'required-absent', status: 'missing' });
      expect(roster).toContainEqual({ agentId: 'completed-optional', status: 'completed' });
      expect(roster).toContainEqual({ agentId: 'failed', status: 'failed' });
      expect(roster).toContainEqual({ agentId: 'skipped', status: 'skipped' });

      const defaultPayload = renderDryRunPayload(result);
      const disabledPayload = renderDryRunPayload(result, undefined, {
        previewPerAgentChecks: false,
      });
      const previewPayload = renderDryRunPayload(result, undefined, {
        previewPerAgentChecks: true,
      });
      expect(defaultPayload).not.toHaveProperty('perAgentCheckPreviews');
      expect(disabledPayload).not.toHaveProperty('perAgentCheckPreviews');
      expect(disabledPayload.check).toEqual(defaultPayload.check);
      expect(previewPayload.check).toEqual(defaultPayload.check);
      expect(previewPayload.writes).toEqual([]);

      const requests: PerAgentCheckCreateRequest[] = [];
      const enabled = createPerAgentChecks(
        {
          async create(request) {
            requests.push(request);
            return {
              id: requests.length,
              name: request.name,
              headSha: request.head_sha,
              externalId: request.external_id,
              status: 'queued',
              conclusion: null,
              detailsUrl: request.details_url,
            };
          },
        },
        {
          enabled: true,
          runId: result.runId,
          headSha: result.headSha,
          dashboardOrigin,
          // Feed the complete workflow roster directly, independent of preview output.
          specialists: roster,
        },
      );
      expect(requests).toEqual([]);
      const confirmed = await enabled.create();
      const previews = previewPayload.perAgentCheckPreviews ?? [];
      const previewKeys = sorted(previews, ({ agentId, headSha }) => `${agentId}|${headSha}`);
      const requestKeys = sorted(
        requests,
        ({ name, head_sha, external_id, details_url }) =>
          `${name.slice(name.lastIndexOf(' / ') + 3)}|${head_sha}|${external_id}|${details_url}`,
      );
      expect(requestKeys).toEqual(
        sorted(
          previews,
          ({ agentId, headSha }) =>
            `${agentId}|${headSha}|run:${result.runId}:agent:${agentId}|${dashboardOrigin}/dashboard/runs/${result.runId}`,
        ),
      );
      expect(previewKeys).toEqual(
        sorted(confirmed, ({ agentId, check }) => `${agentId}|${check.headSha}`),
      );
      expect(requests.every((request) => request.head_sha === result.headSha)).toBe(true);
      expect(new Set(requests.map(({ external_id }) => external_id)).size).toBe(requests.length);
      expect(confirmed.map(({ agentId }) => agentId)).toEqual([
        'completed-optional',
        'completed-required',
      ]);

      const disabledRequests: PerAgentCheckCreateRequest[] = [];
      const disabled = createPerAgentChecks(
        {
          async create(request) {
            disabledRequests.push(request);
            throw new Error('unexpected write');
          },
        },
        {
          runId: result.runId,
          headSha: result.headSha,
          dashboardOrigin,
          specialists: roster,
        },
      );
      expect(await disabled.create()).toEqual([]);
      expect(disabledRequests).toEqual([]);

      const explicitlyDisabledRequests: PerAgentCheckCreateRequest[] = [];
      const explicitlyDisabled = createPerAgentChecks(
        {
          async create(request) {
            explicitlyDisabledRequests.push(request);
            throw new Error('unexpected write');
          },
        },
        {
          enabled: false,
          runId: result.runId,
          headSha: result.headSha,
          dashboardOrigin,
          specialists: roster,
        },
      );
      expect(await explicitlyDisabled.create()).toEqual([]);
      expect(explicitlyDisabledRequests).toEqual([]);
    }

    expect(runs[0]?.runId).not.toBe(runs[1]?.runId);
    expect(runs[0]?.headSha).not.toBe(runs[1]?.headSha);
  });

  it('does not expose a rejected create as a confirmed check', async () => {
    const result = await runMockReview({
      tenantId: 'tenant',
      repository: 'example/repo',
      pullRequestNumber: 43,
      headSha: 'c'.repeat(40),
      files: [{ path: 'src/review.ts', content: 'export const reviewed = true;\n' }],
      specialists: [{ agentId: 'completed', status: 'completed' }],
    });
    const creation = createPerAgentChecks(
      {
        async create() {
          throw new Error('writer unavailable');
        },
      },
      {
        enabled: true,
        runId: result.runId,
        headSha: result.headSha,
        dashboardOrigin,
        specialists: result.workflowState.specialistResults.map(({ agentId, status }) => ({
          agentId,
          status,
        })),
      },
    );

    await expect(creation.create()).rejects.toThrow('writer unavailable');
    expect(creation.created).toEqual([]);
    expect(creation.uncertainAgentId).toBe('completed');
    await expect(creation.create()).rejects.toMatchObject({
      name: CheckRunLifecycleError.name,
      reason: 'transition',
    });
    expect(creation.created).toEqual([]);
  });
});
