import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '../src/index.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(WorkflowDocumentSchema.parse(value)))
    .digest('hex');
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const changedPath = 'src/changed.ts';
const steadyPath = 'src/steady.ts';
const oldContent = 'function check(value: string) { eval(value); }';
const steadyContent = 'function inspect(value: string) { eval(value); }';

async function makePrior(path: string, content: string): Promise<ReconciliationPrior> {
  const response = await new MockModelGateway().complete({
    headSha: baseSha,
    files: [{ path, content }],
  });
  const finding = response.findings[0];
  if (!finding) throw new Error('Pinned mock fixture did not produce the supported finding');
  return {
    tenantId: 'tenant',
    repository: 'org/repo',
    pullRequestNumber: 1,
    headSha: baseSha,
    path,
    content,
    fingerprint: finding.fingerprint,
    state: 'open',
    agentKey: 'mock-reviewer',
    rule: 'security/no-eval',
    algorithm: 'ctr-finding/v2',
    anchorCodec: 'typescript-5.9.3/ast-v1',
  };
}

const workflowInput = {
  baseSha,
  headSha,
  changes: [{ path: changedPath }],
  agents: [
    { id: 'overlapping', paths: [changedPath] },
    { id: 'unrelated', paths: ['src/other.ts'] },
  ],
  findings: [
    { id: 'changed-finding', status: 'open' as const },
    { id: 'steady-finding', status: 'open' as const },
    { id: 'closed-finding', status: 'closed' as const },
  ],
};

async function replay(changedContent: string) {
  if (digest(document) !== pin) throw new Error('Workflow fixture pin mismatch');
  const priors = new Map([
    ['changed-finding', await makePrior(changedPath, oldContent)],
    ['steady-finding', await makePrior(steadyPath, steadyContent)],
  ]);
  const specialist = vi.fn(async (request: { agentId: string; headSha: string }) => ({
    ...request,
    status: 'completed' as const,
  }));
  const observations: { findingId: string; headSha: string; reconciliation: unknown }[] = [];
  const verify = vi.fn(async (request: { findingId: string; headSha: string }) => {
    const prior = priors.get(request.findingId);
    if (!prior) throw new Error('Missing prior finding');
    const content = request.findingId === 'changed-finding' ? changedContent : steadyContent;
    const observed = await runMockReviewWithReconciliation(
      {
        tenantId: prior.tenantId,
        repository: prior.repository,
        pullRequestNumber: prior.pullRequestNumber,
        headSha: request.headSha,
        files: [{ path: prior.path, content }],
      } satisfies ReviewInput,
      prior,
    );
    if (observed.reconciliation.classification === 'unknown')
      throw new Error(`Unknown observation: ${observed.reconciliation.reason}`);
    observations.push({
      findingId: request.findingId,
      headSha: request.headSha,
      reconciliation: observed.reconciliation,
    });
    return {
      findingId: request.findingId,
      headSha: request.headSha,
      status: 'open' as const,
    };
  });
  const result = await runIncrementalWorkflowSmoke(document, pin, workflowInput, {
    specialist,
    verify,
  });
  return { result, specialist, verify, observations };
}

describe('incremental anchor replay', () => {
  it('reconciles moved and unchanged open findings at the planned head', async () => {
    const { result, specialist, verify, observations } = await replay(`\n\n${oldContent}`);
    expect(result.outcome).toBe('completed');
    expect(result.plan?.agents).toEqual(['overlapping']);
    expect(specialist).toHaveBeenCalledTimes(1);
    expect(specialist.mock.calls.map(([request]) => request)).toEqual([
      { agentId: 'overlapping', headSha },
    ]);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'changed-finding', headSha },
      { findingId: 'steady-finding', headSha },
    ]);
    expect(result.verifications).toEqual([
      { findingId: 'changed-finding', headSha, status: 'open' },
      { findingId: 'steady-finding', headSha, status: 'open' },
    ]);
    expect(observations).toEqual([
      {
        findingId: 'changed-finding',
        headSha,
        reconciliation: expect.objectContaining({
          classification: 'unchanged',
          reason: 'matched',
          currentLine: 3,
        }),
      },
      {
        findingId: 'steady-finding',
        headSha,
        reconciliation: expect.objectContaining({
          classification: 'unchanged',
          reason: 'matched',
          currentLine: 1,
        }),
      },
    ]);
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
  }, 30000);

  it('records scoped absence without changing finding lifecycle status', async () => {
    const { result, observations } = await replay(
      'function check(value: string) { return value; }',
    );
    expect(result.outcome).toBe('completed');
    expect(result.verifications).toEqual([
      { findingId: 'changed-finding', headSha, status: 'open' },
      { findingId: 'steady-finding', headSha, status: 'open' },
    ]);
    expect(observations).toEqual([
      {
        findingId: 'changed-finding',
        headSha,
        reconciliation: expect.objectContaining({
          classification: 'resolved_in_observed_scope',
          reason: 'absent',
        }),
      },
      {
        findingId: 'steady-finding',
        headSha,
        reconciliation: expect.objectContaining({ classification: 'unchanged' }),
      },
    ]);
  }, 30000);

  it('fails unknown ambiguous observations and prevents finish', async () => {
    const { result, verify } = await replay(`${oldContent}\n${oldContent}`);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]![0]).toEqual({ findingId: 'changed-finding', headSha });
    expect(result.outcome).toBe('failed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
    expect(result.graph.prevented).toEqual(['finish']);
    expect(result.verifications).toEqual([]);
  }, 30000);
});
