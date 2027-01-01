import { describe, expect, it } from 'vitest';
import {
  explainIncrementalReview,
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
} from '../src/index.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { WorkflowDocumentSchema } from '@ctr/core';

const oldPath = 'src/old.ts';
const newPath = 'src/new.ts';
const companionPath = 'src/companion.ts';
const original = 'function alpha(value: string) { eval(value); }';
const companion = 'function beta(value: string) { eval(value); }';
const replacement = 'function gamma(value: string) { eval(1); }\nexport const marker = true;';
const heads = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40));
const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const agents = [
  { id: 'security', paths: [oldPath, newPath, companionPath] },
  { id: 'docs', paths: ['docs/guide.md'] },
];

async function prior(
  path: string,
  content: string,
  headSha: string,
): Promise<ReconciliationPrior[]> {
  const response = await new MockModelGateway().complete({ headSha, files: [{ path, content }] });
  return response.findings
    .filter((finding) => finding.title.includes('eval'))
    .map((finding) => ({
      tenantId: 'tenant',
      repository: 'org/repo',
      pullRequestNumber: 1,
      headSha,
      path,
      content,
      fingerprint: finding.fingerprint,
      state: 'open',
      agentKey: 'mock-reviewer',
      rule: 'security/no-eval',
      algorithm: 'ctr-finding/v2',
      anchorCodec: 'typescript-5.9.3/ast-v1',
    }));
}

describe('incremental rename round trip', () => {
  it('plans, attributes, and verifies two identities across rename, reuse, and reversal', async () => {
    const observations = [
      { [oldPath]: 'export const empty = true;', [companionPath]: companion },
      { [oldPath]: replacement, [companionPath]: companion },
      { [oldPath]: original, [companionPath]: companion },
    ];
    const changes = [
      [{ path: newPath, previousPath: oldPath }],
      [{ path: oldPath }, { path: newPath }],
      [{ path: oldPath, previousPath: newPath }],
    ];
    const expectedAgents = [['security'], ['security'], ['security']];
    const inventory = [
      ...(await prior(oldPath, original, heads[0]!)),
      ...(await prior(companionPath, companion, heads[0]!)),
    ].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
    expect(inventory.map(({ fingerprint }) => fingerprint)).toHaveLength(2);
    expect(new Set(inventory.map(({ fingerprint }) => fingerprint)).size).toBe(2);

    for (let index = 0; index < 3; index++) {
      const input = {
        baseSha: heads[index]!,
        headSha: heads[index + 1]!,
        changes: changes[index]!,
        agents,
        findings: inventory.map(({ fingerprint }) => ({
          id: fingerprint,
          status: 'open' as const,
        })),
      };
      const explanation = explainIncrementalReview(input);
      expect(explanation.agents.map(({ agentId }) => agentId)).toEqual(expectedAgents[index]);
      expect(explanation.verifications).toEqual(
        inventory.map(({ fingerprint }) => ({
          findingId: fingerprint,
          headSha: heads[index + 1]!,
        })),
      );
      if (index === 0) {
        expect(explanation.agents[0]?.matches).toEqual([
          { path: newPath, side: 'current', previousPath: oldPath },
          { path: oldPath, side: 'old', currentPath: newPath },
        ]);
      }
      if (index === 1) {
        expect(explanation.agents[0]?.matches).toEqual([
          { path: newPath, side: 'current' },
          { path: oldPath, side: 'current' },
        ]);
      }
      if (index === 2) {
        expect(explanation.agents[0]?.matches).toEqual([
          { path: newPath, side: 'old', currentPath: oldPath },
          { path: oldPath, side: 'current', previousPath: newPath },
        ]);
      }

      const results = await Promise.all(
        inventory.map((finding) =>
          runMockReviewWithReconciliation(
            {
              tenantId: finding.tenantId,
              repository: finding.repository,
              pullRequestNumber: finding.pullRequestNumber,
              headSha: heads[index + 1]!,
              files: Object.entries(observations[index]!).map(([path, content]) => ({
                path,
                content,
              })),
            },
            {
              ...finding,
              state: index === 2 && finding.path === oldPath ? 'resolved' : finding.state,
            },
          ),
        ),
      );
      expect(
        results.map(({ reconciliation }) => [reconciliation.path, reconciliation.classification]),
      ).toEqual(
        inventory.map(({ path }) => [
          path,
          path === oldPath
            ? index === 2
              ? 'regressed'
              : 'resolved_in_observed_scope'
            : 'unchanged',
        ]),
      );
    }
  }, 30000);

  it('does not treat an ambiguous move as verified and does not accept a delayed intermediate SHA', async () => {
    const [finding] = await prior(oldPath, original, heads[0]!);
    expect(finding).toBeDefined();
    const ambiguous = await runMockReviewWithReconciliation(
      {
        tenantId: finding!.tenantId,
        repository: finding!.repository,
        pullRequestNumber: finding!.pullRequestNumber,
        headSha: heads[1]!,
        files: [{ path: oldPath, content: original }],
      },
      { ...finding!, content: `${original}\n${original}` },
    );
    expect(ambiguous.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'observation_failed',
    });
    const verified = await runMockReviewWithReconciliation(
      {
        tenantId: finding!.tenantId,
        repository: finding!.repository,
        pullRequestNumber: finding!.pullRequestNumber,
        headSha: heads[1]!,
        files: [{ path: oldPath, content: original }],
      },
      finding!,
    );
    expect(verified.reconciliation.classification).toBe('unchanged');

    const digest = createHash('sha256')
      .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
      .digest('hex');
    expect(digest).toBe(pin);
    const replay = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: heads[1]!,
        headSha: heads[2]!,
        changes: [{ path: oldPath }],
        agents,
        findings: [{ id: 'open-finding', status: 'open' }],
      },
      {
        specialist: async (request) => ({ ...request, status: 'completed' }),
        verify: async (request) => ({ ...request, headSha: heads[1]!, status: 'open' }),
      },
    );
    expect(replay.outcome).toBe('failed');
    expect(replay.verifications).toEqual([]);
    expect(replay.graph.prevented).toEqual(['finish']);
  }, 30000);
});
