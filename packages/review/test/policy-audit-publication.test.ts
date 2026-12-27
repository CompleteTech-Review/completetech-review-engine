import { expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { renderPolicyAuditDryRun } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

it('renders complete and incomplete review-wide CI availability, with scope binding', async () => {
  const result = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const snapshot = {
    tenantId: result.tenantId,
    repository: result.repository,
    pullRequestNumber: 1,
    scope: { installationId: 1, repositoryId: 2, headSha: result.headSha },
    evidence: [],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  const payload = renderPolicyAuditDryRun(result, snapshot);
  expect(payload.review.body).toContain('No CI evidence is available for this review.');
  expect(payload.check.output.summary).toContain('No CI evidence is available for this review.');
  expect(payload.writes).toEqual([]);
  expect(
    renderPolicyAuditDryRun(result, { ...snapshot, complete: false }).check.output.summary,
  ).toContain('unknown');
  for (const wrong of [
    { tenantId: 'other' },
    { repository: 'other/repo' },
    { pullRequestNumber: 2 },
    { scope: { ...snapshot.scope, headSha: 'b'.repeat(40) } },
  ])
    expect(() => renderPolicyAuditDryRun(result, { ...snapshot, ...wrong })).toThrow();
});

it('reports matching evidence per finding without changing the decision or published level', async () => {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const finding = {
    id: 'finding',
    fingerprint: 'fp',
    agentId: 'policy-audit',
    title: 'Notice',
    body: 'Add a notice',
    severity: 'medium',
    evidenceLevel: 'static_tool',
    confidence: 0.8,
    file: 'NOTICE',
    status: 'open',
    headSha: base.headSha,
  } as const;
  const result = { ...base, findings: [finding] };
  const scope = { installationId: 1, repositoryId: 2, headSha: base.headSha };
  const evidence = {
    ...scope,
    findingId: 'finding',
    kind: 'ci-license-report',
    tier: 1,
    outcome: 'reproduced',
    source: 'test',
    evidenceLevel: 'test_reproduced',
    evidenceRef: 'report',
  };
  const snapshot = {
    tenantId: result.tenantId,
    repository: result.repository,
    pullRequestNumber: 1,
    scope,
    evidence: [evidence],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  const payload = renderPolicyAuditDryRun(result, snapshot);
  expect(payload.review.body).toContain('Matching CI evidence supports this finding.');
  expect(payload.review.body).toContain('static_tool');
  expect(payload.summary.decisionOutcome).toBe(base.decision.outcome);
  expect(
    renderPolicyAuditDryRun(result, {
      ...snapshot,
      evidence: [{ ...evidence, findingId: 'other' }],
    }).review.body,
  ).toContain('none reproduces this finding');
  expect(() =>
    renderPolicyAuditDryRun(result, { ...snapshot, evidence: [{ ...evidence, repositoryId: 99 }] }),
  ).toThrow();
  expect(() =>
    renderPolicyAuditDryRun({ ...result, findings: [finding, finding] }, snapshot),
  ).toThrow();
});

it('includes the availability message on an eligible inline finding card', async () => {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const finding = {
    id: 'finding',
    fingerprint: 'fp',
    agentId: 'policy-audit',
    title: 'Notice',
    body: 'Add a notice',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'NOTICE',
    line: 1,
    status: 'open',
    headSha: base.headSha,
  } as const;
  const result = { ...base, findings: [finding] };
  const snapshot = {
    tenantId: result.tenantId,
    repository: result.repository,
    pullRequestNumber: 1,
    scope: { installationId: 1, repositoryId: 2, headSha: base.headSha },
    evidence: [],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  const payload = renderPolicyAuditDryRun(result, snapshot, syntheticDiffContext(result));
  expect(payload.review.comments).toHaveLength(1);
  expect(payload.review.comments[0]?.body).toContain(
    'No CI evidence is available for this review.',
  );
});
