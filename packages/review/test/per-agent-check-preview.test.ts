import { describe, expect, it } from 'vitest';
import { renderDryRunPayload, runMockReview } from '../src/index.js';

const headSha = 'a'.repeat(40);

describe('offline per-agent check preview', () => {
  it('is opt-in and previews only completed specialist execution without changing the aggregate', async () => {
    const result = await runMockReview({
      tenantId: 'tenant',
      repository: 'example/repo',
      pullRequestNumber: 1,
      headSha,
      files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
      policyLayers: [
        { scope: 'repository', version: '1', values: { mandatoryAgents: ['absent'] } },
      ],
      specialists: [
        { agentId: 'done', status: 'completed' },
        { agentId: 'skipped', status: 'skipped' },
        { agentId: 'missing', status: 'missing' },
        { agentId: 'failed', status: 'failed' },
      ],
    });
    const defaultPayload = renderDryRunPayload(result);
    const disabled = renderDryRunPayload(result, undefined, { previewPerAgentChecks: false });
    const enabled = renderDryRunPayload(result, undefined, { previewPerAgentChecks: true });

    expect(defaultPayload).not.toHaveProperty('perAgentCheckPreviews');
    expect(disabled).not.toHaveProperty('perAgentCheckPreviews');
    expect(enabled.perAgentCheckPreviews).toEqual([
      { agentId: 'done', headSha, executionStatus: 'completed' },
    ]);
    expect(
      result.workflowState.specialistResults.find((item) => item.agentId === 'absent')?.status,
    ).toBe('missing');
    expect(enabled.check).toEqual(defaultPayload.check);
    expect(enabled.review).toEqual(defaultPayload.review);
    expect(enabled.summary).toEqual(defaultPayload.summary);
    expect(enabled.writes).toEqual([]);
  });
});
