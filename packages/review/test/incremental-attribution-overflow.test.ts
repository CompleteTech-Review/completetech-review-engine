import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  explainIncrementalReview,
  MAX_INCREMENTAL_ATTRIBUTION_MATCHES,
} from '../src/incremental-path-attribution.js';
import { planIncrementalReview, type IncrementalReviewInput } from '../src/incremental-plan.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function makeInput(selectedAgentCount: number): IncrementalReviewInput {
  const changes = Array.from({ length: 20 }, (_, index) => ({
    path: `current/file-${String(index).padStart(2, '0')}.ts`,
    previousPath: `previous/file-${String(index).padStart(2, '0')}.ts`,
  }));
  const changedPaths = changes.flatMap((change) => [change.path, change.previousPath]);
  return {
    baseSha,
    headSha,
    changes,
    agents: [
      ...Array.from({ length: selectedAgentCount }, (_, index) => ({
        id: `agent-${String(index).padStart(3, '0')}`,
        paths: [...changedPaths],
      })),
      { id: 'unrelated', paths: ['unmodified/control.ts'] },
    ],
    findings: [
      { id: 'open-control', status: 'open' },
      { id: 'closed-control', status: 'closed' },
    ],
  };
}

function handlers() {
  return {
    specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
      ...request,
      status: 'completed' as const,
    })),
    verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
      ...request,
      status: 'open' as const,
    })),
  };
}

describe('incremental attribution overflow', () => {
  it('explains the exact boundary and refuses one more agent while execution completes all work', async () => {
    expect(MAX_INCREMENTAL_ATTRIBUTION_MATCHES).toBe(10_000);
    const atBoundary = makeInput(250);
    const boundaryPlan = planIncrementalReview(atBoundary);
    const boundaryExplanation = explainIncrementalReview(atBoundary);

    expect(boundaryPlan.agents).toHaveLength(250);
    expect(boundaryPlan.agents).not.toContain('unrelated');
    expect(boundaryExplanation.agents.map(({ agentId }) => agentId)).toEqual(boundaryPlan.agents);
    expect(
      boundaryExplanation.agents.reduce((total, agent) => total + agent.matches.length, 0),
    ).toBe(MAX_INCREMENTAL_ATTRIBUTION_MATCHES);
    expect(boundaryExplanation.agents[0]?.matches).toContainEqual({
      path: 'current/file-00.ts',
      side: 'current',
      previousPath: 'previous/file-00.ts',
    });
    expect(boundaryExplanation.agents[0]?.matches).toContainEqual({
      path: 'previous/file-00.ts',
      side: 'old',
      currentPath: 'current/file-00.ts',
    });
    expect(boundaryExplanation.verifications).toEqual([{ findingId: 'open-control', headSha }]);

    const overBudget = makeInput(251);
    const executionPlan = planIncrementalReview(overBudget);
    expect(executionPlan.agents).toHaveLength(251);
    expect(executionPlan.agents).not.toContain('unrelated');
    expect(() => explainIncrementalReview(overBudget)).toThrow(/attribution match limit/i);

    const contentDigest = createHash('sha256')
      .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
      .digest('hex');
    expect(contentDigest).toBe(pin);
    const injected = handlers();
    const result = await runIncrementalWorkflowSmoke(document, pin, overBudget, injected);

    expect(result.outcome).toBe('completed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
    expect(result.plan?.agents).toEqual(executionPlan.agents);
    expect(injected.specialist).toHaveBeenCalledTimes(executionPlan.agents.length);
    expect(injected.specialist.mock.calls.map(([request]) => request)).toEqual(
      executionPlan.agents.map((agentId) => ({ agentId, headSha })),
    );
    expect(injected.verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'open-control', headSha },
    ]);
    expect(result.verifications).toEqual([{ findingId: 'open-control', headSha, status: 'open' }]);
  });
});
