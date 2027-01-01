import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '../src/index.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';
import type { IncrementalReviewInput } from '../src/incremental-plan.js';
import { observeReconciliationTarget } from '../src/fingerprint-anchor.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

async function prior(path: string, content: string): Promise<ReconciliationPrior> {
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

async function exercise(
  changes: IncrementalReviewInput['changes'],
  files: ReviewInput['files'],
  identities: readonly { id: string; destination: string; content: string }[],
  agents: IncrementalReviewInput['agents'],
  findings: IncrementalReviewInput['findings'],
) {
  const parsedDocument = WorkflowDocumentSchema.parse(document);
  if (createHash('sha256').update(JSON.stringify(parsedDocument)).digest('hex') !== pin)
    throw new Error('Workflow fixture pin mismatch');
  const records = new Map(
    await Promise.all(
      identities.map(async ({ id, destination, content }) => {
        // The prior source snippet is fingerprinted at its asserted destination.
        const record = await prior(destination, content);
        return [id, { ...record, path: destination, content }] as const;
      }),
    ),
  );
  const specialistCalls: { agentId: string; headSha: string }[] = [];
  const verifyCalls: { findingId: string; headSha: string }[] = [];
  const reconciliations: { findingId: string; classification: string; reason: string }[] = [];
  const result = await runIncrementalWorkflowSmoke(
    document,
    pin,
    {
      baseSha,
      headSha,
      changes,
      agents,
      findings,
    },
    {
      async specialist(request) {
        specialistCalls.push(request);
        return { ...request, status: 'completed' };
      },
      async verify(request) {
        verifyCalls.push(request);
        const identity = records.get(request.findingId);
        if (!identity) throw new Error(`Missing supplied identity for ${request.findingId}`);
        const observed = await runMockReviewWithReconciliation(
          {
            tenantId: identity.tenantId,
            repository: identity.repository,
            pullRequestNumber: identity.pullRequestNumber,
            headSha: request.headSha,
            files,
          },
          identity,
        );
        reconciliations.push({
          findingId: request.findingId,
          classification: observed.reconciliation.classification,
          reason: observed.reconciliation.reason,
        });
        if (observed.reconciliation.classification === 'unknown')
          throw new Error(`Uncertain supplied identity: ${observed.reconciliation.reason}`);
        return { ...request, status: 'open' };
      },
    },
  );
  return { result, specialistCalls, verifyCalls, reconciliations };
}

describe('incremental path exchange', () => {
  it('tracks both explicit identities through a swap, including paths that still exist', async () => {
    const a = 'src/a.ts';
    const b = 'src/b.ts';
    const alpha = 'function alpha(value: string) { eval(value); }';
    const beta = 'function beta(value: string) { eval(value); }';
    const agents = [
      { id: 'agent-a', paths: [a] },
      { id: 'agent-b', paths: [b] },
      { id: 'agent-both', paths: [a, b] },
      { id: 'agent-unrelated', paths: ['src/other.ts'] },
    ];
    const findings = [
      { id: 'finding-a', status: 'open' as const },
      { id: 'finding-b', status: 'open' as const },
      { id: 'closed-control', status: 'closed' as const },
    ];
    const changes = [
      { path: a, previousPath: b },
      { path: b, previousPath: a },
    ];
    const files = [
      { path: a, content: beta },
      { path: b, content: alpha },
    ];
    const identities = [
      { id: 'finding-a', destination: b, content: alpha },
      { id: 'finding-b', destination: a, content: beta },
    ];
    const forward = await exercise(changes, files, identities, agents, findings);
    const reversed = await exercise(
      [...changes].reverse(),
      [...files].reverse(),
      [...identities].reverse(),
      [...agents].reverse(),
      [...findings].reverse(),
    );

    for (const run of [forward, reversed]) {
      expect(run.result.outcome).toBe('completed');
      expect(run.result.plan?.agents).toEqual(['agent-a', 'agent-b', 'agent-both']);
      expect(run.specialistCalls).toEqual([
        { agentId: 'agent-a', headSha },
        { agentId: 'agent-b', headSha },
        { agentId: 'agent-both', headSha },
      ]);
      expect(run.verifyCalls).toEqual([
        { findingId: 'finding-a', headSha },
        { findingId: 'finding-b', headSha },
      ]);
      expect(run.result.verifications).toEqual([
        { findingId: 'finding-a', headSha, status: 'open' },
        { findingId: 'finding-b', headSha, status: 'open' },
      ]);
      expect(run.reconciliations).toEqual([
        { findingId: 'finding-a', classification: 'unchanged', reason: 'matched' },
        { findingId: 'finding-b', classification: 'unchanged', reason: 'matched' },
      ]);
    }
    expect(reversed.result).toEqual(forward.result);
    expect(reversed.reconciliations).toEqual(forward.reconciliations);
  }, 30000);

  it('follows an explicit move into a vacated path and retains ambiguity', async () => {
    const vacated = 'src/vacated.ts';
    const source = 'src/source.ts';
    const snippet = 'function moved(value: string) { eval(value); }';
    const files = [{ path: vacated, content: snippet }];
    const agents = [
      { id: 'old-name-agent', paths: [source] },
      { id: 'new-name-agent', paths: [vacated] },
    ];
    const findings = [
      { id: 'moved-finding', status: 'open' as const },
      { id: 'closed-control', status: 'closed' as const },
    ];
    const mapped = await exercise(
      [{ path: vacated, previousPath: source }],
      files,
      [{ id: 'moved-finding', destination: vacated, content: snippet }],
      agents,
      findings,
    );
    expect(mapped.result.outcome).toBe('completed');
    expect(mapped.specialistCalls).toEqual([
      { agentId: 'new-name-agent', headSha },
      { agentId: 'old-name-agent', headSha },
    ]);
    expect(mapped.verifyCalls).toEqual([{ findingId: 'moved-finding', headSha }]);
    expect(mapped.reconciliations).toEqual([
      { findingId: 'moved-finding', classification: 'unchanged', reason: 'matched' },
    ]);

    const ambiguousPrior = await prior(vacated, snippet);
    await expect(
      observeReconciliationTarget(
        vacated,
        snippet,
        'function moved(value: string) { eval(value); eval(value); }',
        ambiguousPrior.fingerprint,
      ),
    ).rejects.toMatchObject({ name: 'FingerprintAnchorError', code: 'UNANCHORABLE' });
  }, 30000);
});
