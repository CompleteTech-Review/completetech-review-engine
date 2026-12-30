import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
} from '../src/index.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const digest = createHash('sha256')
  .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
  .digest('hex');
const base = 'a'.repeat(40);
const movedHead = 'b'.repeat(40);
const quietHead = 'c'.repeat(40);
const restoredHead = 'd'.repeat(40);
const movedPath = 'src/moved.ts';
const removedPath = 'src/removed.ts';
const movedCode = 'function inspect(value: string) { eval(value); }';
const removedCode = 'function check(value: string) { eval(value); }';
const cleanCode = 'function check(value: string) { return value; }';

type Inventory = { id: string; status: 'open' | 'closed' }[];

async function prior(
  findingId: string,
  path: string,
  content: string,
  headSha: string,
  state: 'open' | 'resolved' = 'open',
): Promise<ReconciliationPrior> {
  const response = await new MockModelGateway().complete({ headSha, files: [{ path, content }] });
  const finding = response.findings[0];
  if (!finding) throw new Error(`Mock fixture did not produce ${findingId}`);
  return {
    tenantId: 'tenant',
    repository: 'org/repo',
    pullRequestNumber: 1,
    headSha,
    path,
    content,
    fingerprint: finding.fingerprint,
    state,
    agentKey: 'mock-reviewer',
    rule: 'security/no-eval',
    algorithm: 'ctr-finding/v2',
    anchorCodec: 'typescript-5.9.3/ast-v1',
  };
}

const agents = [
  { id: 'security', paths: [movedPath, removedPath] },
  { id: 'docs', paths: ['docs/guide.md'] },
];

describe('incremental closure replay', () => {
  it('carries verified inventory through successive heads and distinguishes regression', async () => {
    expect(digest).toBe(pin);
    const movedPrior = await prior('moved-finding', movedPath, movedCode, base);
    const removedPrior = await prior('removed-finding', removedPath, removedCode, base);
    const inventory: Inventory = [
      { id: 'moved-finding', status: 'open' },
      { id: 'removed-finding', status: 'open' },
    ];
    const calls: { sha: string; id: string; result: string }[] = [];

    const compare = async (
      baseSha: string,
      headSha: string,
      changedPath: string,
      contents: Record<string, string>,
      histories: Map<string, ReconciliationPrior>,
    ) => {
      const specialist = vi.fn(async (request: { agentId: string; headSha: string }) => ({
        ...request,
        status: 'completed' as const,
      }));
      const verify = vi.fn(async (request: { findingId: string; headSha: string }) => {
        const history = histories.get(request.findingId);
        if (!history) throw new Error('Missing caller-supplied finding history');
        const observed = await runMockReviewWithReconciliation(
          {
            tenantId: history.tenantId,
            repository: history.repository,
            pullRequestNumber: history.pullRequestNumber,
            headSha: request.headSha,
            files: [{ path: history.path, content: contents[history.path] ?? cleanCode }],
          },
          history,
        );
        const classification = observed.reconciliation.classification;
        if (classification === 'unknown') throw new Error('Unknown reconciliation');
        calls.push({ sha: request.headSha, id: request.findingId, result: classification });
        // This is an explicit synthetic caller decision: observed absence closes this inventory row.
        const status: 'open' | 'closed' =
          classification === 'resolved_in_observed_scope' ? 'closed' : 'open';
        return { ...request, status };
      });
      const result = await runIncrementalWorkflowSmoke(
        document,
        pin,
        {
          baseSha,
          headSha,
          changes: [{ path: changedPath }],
          agents,
          findings: structuredClone(inventory),
        },
        { specialist, verify },
      );
      if (result.outcome === 'completed') {
        inventory.splice(
          0,
          inventory.length,
          ...result.verifications
            .map(({ findingId, status }) => ({
              id: findingId,
              status,
            }))
            .concat(inventory.filter((finding) => finding.status === 'closed')),
        );
      }
      return { result, specialist, verify };
    };

    const first = await compare(
      base,
      movedHead,
      movedPath,
      {
        [movedPath]: `\n\n${movedCode}`,
        [removedPath]: cleanCode,
      },
      new Map([
        ['moved-finding', movedPrior],
        ['removed-finding', removedPrior],
      ]),
    );
    expect(first.result.plan?.agents).toEqual(['security']);
    expect(first.specialist.mock.calls.map(([request]) => request)).toEqual([
      { agentId: 'security', headSha: movedHead },
    ]);
    expect(first.verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'moved-finding', headSha: movedHead },
      { findingId: 'removed-finding', headSha: movedHead },
    ]);
    expect(first.result.verifications).toEqual([
      { findingId: 'moved-finding', headSha: movedHead, status: 'open' },
      { findingId: 'removed-finding', headSha: movedHead, status: 'closed' },
    ]);
    expect(inventory).toEqual([
      { id: 'moved-finding', status: 'open' },
      { id: 'removed-finding', status: 'closed' },
    ]);
    const movedAtHead = await prior('moved-finding', movedPath, `\n\n${movedCode}`, movedHead);
    const resolvedAtHead = { ...removedPrior, headSha: movedHead, state: 'resolved' as const };

    const second = await compare(
      movedHead,
      quietHead,
      'docs/guide.md',
      {
        [movedPath]: `\n\n${movedCode}`,
      },
      new Map([['moved-finding', movedAtHead]]),
    );
    expect(second.result.plan?.agents).toEqual(['docs']);
    expect(second.specialist.mock.calls.map(([request]) => request)).toEqual([
      { agentId: 'docs', headSha: quietHead },
    ]);
    expect(second.verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'moved-finding', headSha: quietHead },
    ]);
    expect(second.result.verifications).toEqual([
      { findingId: 'moved-finding', headSha: quietHead, status: 'open' },
    ]);
    expect(inventory).toEqual([
      { id: 'moved-finding', status: 'open' },
      { id: 'removed-finding', status: 'closed' },
    ]);

    const movedAtQuietHead = await prior('moved-finding', movedPath, `\n\n${movedCode}`, quietHead);
    const third = await compare(
      quietHead,
      restoredHead,
      removedPath,
      {
        [movedPath]: `\n\n${movedCode}`,
        [removedPath]: removedCode,
      },
      new Map([['moved-finding', movedAtQuietHead]]),
    );
    expect(third.result.plan?.agents).toEqual(['security']);
    expect(third.specialist.mock.calls.map(([request]) => request)).toEqual([
      { agentId: 'security', headSha: restoredHead },
    ]);
    expect(third.verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'moved-finding', headSha: restoredHead },
    ]);
    expect(third.result.verifications).toEqual([
      { findingId: 'moved-finding', headSha: restoredHead, status: 'open' },
    ]);

    const regression = await runMockReviewWithReconciliation(
      {
        tenantId: resolvedAtHead.tenantId,
        repository: resolvedAtHead.repository,
        pullRequestNumber: resolvedAtHead.pullRequestNumber,
        headSha: restoredHead,
        files: [{ path: removedPath, content: removedCode }],
      },
      resolvedAtHead,
    );
    expect(regression.reconciliation).toEqual(
      expect.objectContaining({
        classification: 'regressed',
        reason: 'matched',
      }),
    );
    const openRecheck = await runMockReviewWithReconciliation(
      {
        tenantId: movedAtHead.tenantId,
        repository: movedAtHead.repository,
        pullRequestNumber: movedAtHead.pullRequestNumber,
        headSha: restoredHead,
        files: [{ path: movedPath, content: `\n\n${movedCode}` }],
      },
      movedAtHead,
    );
    expect(openRecheck.reconciliation).toEqual(
      expect.objectContaining({
        classification: 'unchanged',
        reason: 'matched',
      }),
    );
    expect(calls).toEqual([
      { sha: movedHead, id: 'moved-finding', result: 'unchanged' },
      { sha: movedHead, id: 'removed-finding', result: 'resolved_in_observed_scope' },
      { sha: quietHead, id: 'moved-finding', result: 'unchanged' },
      { sha: restoredHead, id: 'moved-finding', result: 'unchanged' },
    ]);
  }, 30000);

  it('keeps caller inventory intact when an ambiguous anchor makes verification fail', async () => {
    expect(digest).toBe(pin);
    const history = await prior('ambiguous', movedPath, movedCode, base);
    const inventory: Inventory = [{ id: 'ambiguous', status: 'open' }];
    const before = structuredClone(inventory);
    const specialist = vi.fn(async (request: { agentId: string; headSha: string }) => ({
      ...request,
      status: 'completed' as const,
    }));
    const verify = vi.fn(async (request: { findingId: string; headSha: string }) => {
      const observed = await runMockReviewWithReconciliation(
        {
          tenantId: history.tenantId,
          repository: history.repository,
          pullRequestNumber: history.pullRequestNumber,
          headSha: request.headSha,
          files: [{ path: movedPath, content: `${movedCode}\n${movedCode}` }],
        },
        history,
      );
      expect(observed.reconciliation.classification).toBe('unknown');
      throw new Error('Ambiguous anchor cannot be verified');
    });
    const result = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha: base,
        headSha: movedHead,
        changes: [{ path: movedPath }],
        agents,
        findings: structuredClone(inventory),
      },
      { specialist, verify },
    );
    expect(result.outcome).toBe('failed');
    expect(result.graph.prevented).toEqual(['finish']);
    expect(result.verifications).toEqual([]);
    expect(verify).toHaveBeenCalledWith({ findingId: 'ambiguous', headSha: movedHead });
    expect(inventory).toEqual(before);
  }, 30000);
});
