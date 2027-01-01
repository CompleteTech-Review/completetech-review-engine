import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import {
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '@ctr/review';
import { planAdmittedIncrementalComparison } from '../src/admitted-incremental-comparison.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const repositoryId = '33333333-3333-3333-3333-333333333333';
const previous = 'a'.repeat(40);
const head = 'b'.repeat(40);
const divergent = 'c'.repeat(40);
const renamedPath = 'src/renamed.ts';
const oldRenamedPath = 'src/original.ts';
const steadyPath = 'src/steady.ts';
const fixedPath = 'src/fixed.ts';
const returningPath = 'src/returning.ts';
const missingPath = 'src/missing.ts';
const priorContent = (name: string) => `function ${name}(value: string) { eval(value); }`;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function capture(mergeBaseSha = previous): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: repositoryId,
    repositoryId,
    pullNumber: 9,
    headSha: head,
    app: 'review' as const,
    installationId: repositoryId,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'acme',
    repo: 'repo',
  };
  const entries: [string, string, string?][] = [
    [renamedPath, 'renamed', oldRenamedPath],
    [steadyPath, 'modified'],
    [fixedPath, 'modified'],
    [returningPath, 'modified'],
    [missingPath, 'modified'],
  ];
  const files = entries.map(([filename, status, previousFilename]) => ({
    filename,
    status,
    sha: 'd'.repeat(40),
    ...(previousFilename ? { previousFilename } : {}),
    additions: 1,
    deletions: 0,
    changes: 1,
    content: currentContents[filename] ?? null,
  }));
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'acme',
    repo: 'repo',
    pullNumber: 9,
    headSha: head,
    baseSha: previous,
    mergeBaseSha,
    files,
    diff: 'captured diff',
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: repositoryId,
      repositoryId,
      pullNumber: 9,
      headSha: head,
      app: 'review',
      installationId: repositoryId,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function reader(result: AdmittedCaptureRead) {
  return {
    read: vi.fn(async () => result),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

async function makePrior(
  findingId: string,
  path: string,
  content: string,
  state: 'open' | 'resolved' = 'open',
): Promise<ReconciliationPrior & { findingId: string }> {
  const response = await new MockModelGateway().complete({
    headSha: previous,
    files: [{ path, content }],
  });
  const finding = response.findings[0];
  if (!finding) throw new Error('Mock gateway did not produce the expected eval finding');
  return {
    findingId,
    tenantId: 'tenant',
    repository: 'acme/repo',
    pullRequestNumber: 9,
    headSha: previous,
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

const currentContents: Record<string, string | null> = {
  [renamedPath]: 'export const renamed = true;',
  [steadyPath]: `// moved down\n\n${priorContent('steady')}`,
  [fixedPath]: 'function fixed(value: string) { return value; }',
  [returningPath]: `// returned\n\n${priorContent('returning')}`,
  [missingPath]: null,
};

describe('admitted rename re-verification', () => {
  it('plans overlapping work and reconciles the captured head against generated priors', async () => {
    const inventory = {
      previousReviewedSha: previous,
      agents: [
        { id: 'security', paths: [oldRenamedPath, steadyPath, fixedPath, returningPath] },
        { id: 'docs', paths: ['docs/**'] },
      ],
      findings: [
        { id: 'renamed', status: 'open' as const },
        { id: 'steady', status: 'open' as const },
        { id: 'fixed', status: 'open' as const },
        { id: 'returning', status: 'open' as const },
        { id: 'missing', status: 'open' as const },
      ],
    };
    const admitted = capture();
    const planned = await planAdmittedIncrementalComparison(
      reader(admitted),
      { tenantId, runId, repositoryId, pullNumber: 9, headSha: head },
      inventory,
    );
    expect(planned.eligible).toBe(true);
    if (!planned.eligible) throw new Error('Expected matching merge base to be eligible');
    expect(planned.plan.agents).toEqual(['security']);
    expect(planned.plan.verifications).toEqual([
      { findingId: 'fixed', headSha: head },
      { findingId: 'missing', headSha: head },
      { findingId: 'renamed', headSha: head },
      { findingId: 'returning', headSha: head },
      { findingId: 'steady', headSha: head },
    ]);

    const priors = [];
    priors.push(await makePrior('renamed', oldRenamedPath, priorContent('renamed')));
    priors.push(await makePrior('steady', steadyPath, priorContent('steady')));
    priors.push(await makePrior('fixed', fixedPath, priorContent('fixed')));
    priors.push(await makePrior('returning', returningPath, priorContent('returning'), 'resolved'));
    priors.push(await makePrior('missing', missingPath, priorContent('missing')));
    const observations = [];
    for (const verification of planned.plan.verifications) {
      const prior = priors.find((item) => item.findingId === verification.findingId);
      if (!prior) throw new Error(`Missing prior for ${verification.findingId}`);
      const { findingId: _findingId, ...reconciliationPrior } = prior;
      const content = planned.snapshot.files.find((file) => file.filename === prior.path)?.content;
      const observed = await runMockReviewWithReconciliation(
        {
          tenantId: prior.tenantId,
          repository: prior.repository,
          pullRequestNumber: prior.pullRequestNumber,
          headSha: verification.headSha,
          files: typeof content === 'string' ? [{ path: prior.path, content }] : [],
        } satisfies ReviewInput,
        reconciliationPrior,
      );
      observations.push({
        findingId: verification.findingId,
        headSha: verification.headSha,
        reconciliation: observed.reconciliation,
      });
    }

    expect(observations).toEqual([
      {
        findingId: 'fixed',
        headSha: head,
        reconciliation: expect.objectContaining({
          currentHeadSha: head,
          classification: 'resolved_in_observed_scope',
          reason: 'absent',
        }),
      },
      {
        findingId: 'missing',
        headSha: head,
        reconciliation: expect.objectContaining({
          currentHeadSha: head,
          classification: 'unknown',
          reason: 'current_unavailable',
        }),
      },
      {
        findingId: 'renamed',
        headSha: head,
        reconciliation: expect.objectContaining({
          currentHeadSha: head,
          classification: 'unknown',
          reason: 'current_unavailable',
        }),
      },
      {
        findingId: 'returning',
        headSha: head,
        reconciliation: expect.objectContaining({
          currentHeadSha: head,
          classification: 'regressed',
          reason: 'matched',
          currentLine: 3,
        }),
      },
      {
        findingId: 'steady',
        headSha: head,
        reconciliation: expect.objectContaining({
          currentHeadSha: head,
          classification: 'unchanged',
          reason: 'matched',
          currentLine: 3,
        }),
      },
    ]);
  }, 30000);

  it('does not schedule verifications when the merge base diverges', async () => {
    const planned = await planAdmittedIncrementalComparison(
      reader(capture(divergent)),
      { tenantId, runId, repositoryId, pullNumber: 9, headSha: head },
      {
        previousReviewedSha: previous,
        agents: [{ id: 'security', paths: [steadyPath] }],
        findings: [{ id: 'steady', status: 'open' }],
      },
    );
    expect(planned).toMatchObject({ eligible: false, plan: null });
  });
});
