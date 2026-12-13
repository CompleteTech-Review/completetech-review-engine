import { expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type ReviewModelGateway } from '../src/index.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

it('combines findings from two agents into one COMMENT review by default', async () => {
  const headSha = 'b'.repeat(40);
  const outputs = [
    { agentId: 'fixture-layout', file: 'src/layout.ts', title: 'Align the panel' },
    { agentId: 'fixture-copy', file: 'src/copy.ts', title: 'Update the label' },
  ];
  const gateway: ReviewModelGateway = {
    async complete(request) {
      return {
        findings: outputs.map(({ agentId, file, title }) => ({
          id: agentId,
          fingerprint: agentId,
          agentId,
          file,
          line: 1,
          title,
          body: title,
          severity: 'blocker',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          headSha: request.headSha,
        })),
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
  const result = await runMockReview(
    {
      tenantId: 'fixture-tenant',
      repository: 'fictional/widgets',
      pullRequestNumber: 7,
      headSha,
      files: outputs.map(({ file }) => ({ path: file, content: 'synthetic line 1\n' })),
    },
    gateway,
  );
  const payload = composeConsolidatedReview(result, syntheticDiffContext(result));

  expect(payload.summary).toMatchObject({
    reviewKey: `run:${result.runId}`,
    workflowState: 'changes_requested',
    findings: { total: 2, inline: 2, summaryOnly: 0 },
  });
  expect(payload.review).toMatchObject({ event: 'COMMENT', commit_id: headSha });
  expect(payload.review.comments).toHaveLength(2);
  for (const { file, title } of outputs) {
    expect(payload.review.comments.find((comment) => comment.path === file)?.body).toContain(title);
  }
  expect(payload.writes).toEqual([]);
});
