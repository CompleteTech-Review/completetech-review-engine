import { expect, it, vi } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { renderDryRunPayload, renderPolicyAuditDryRun } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

it.each([
  { event: 'APPROVE', path: 'src/types.d.ts', content: 'export type Answer = number;\n' },
  {
    event: 'REQUEST_CHANGES',
    path: 'src/eval.ts',
    content: 'export const run = (value: string) => eval(value);\n',
  },
])('preserves the state-driven $event preview', async ({ event, path, content }) => {
  const result = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [{ path, content }],
    reviewEventPolicy: 'state_driven',
  });
  const ordinary = renderDryRunPayload(result);
  expect(ordinary.review.event).toBe(event);
  const preview = renderPolicyAuditDryRun(result, {
    tenantId: result.tenantId,
    repository: result.repository,
    pullRequestNumber: result.pullRequestNumber,
    scope: { installationId: 1, repositoryId: 2, headSha: result.headSha },
    evidence: [],
    complete: true,
    additionalCiEvidenceAvailable: false,
  });
  expect(preview).toMatchObject({
    reviewEventPolicy: ordinary.reviewEventPolicy,
    review: { event: ordinary.review.event },
    summary: ordinary.summary,
    writes: [],
  });
});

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

it('keeps inconclusive license references with their finding and marks partial discovery', async () => {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const makeFinding = (id: string, title: string) =>
    ({
      id,
      fingerprint: id,
      agentId: 'policy-audit',
      title,
      body: 'Review this license',
      severity: 'medium',
      evidenceLevel: 'static_tool',
      confidence: 0.8,
      file: 'LICENSE',
      status: 'open',
      headSha: base.headSha,
    }) as const;
  const first = makeFinding('license-a', 'First license finding');
  const second = makeFinding('license-b', 'Second license finding');
  const scope = { installationId: 1, repositoryId: 2, headSha: base.headSha };
  const evidence = {
    ...scope,
    findingId: first.id,
    kind: 'ci-license-report',
    tier: 1,
    outcome: 'inconclusive',
    source: 'test',
    evidenceLevel: 'test_reproduced',
    evidenceRef: ' report-license ',
  };
  const payload = renderPolicyAuditDryRun(
    { ...base, findings: [first, second] },
    {
      tenantId: base.tenantId,
      repository: base.repository,
      pullRequestNumber: 1,
      scope,
      evidence: [evidence],
      complete: false,
      additionalCiEvidenceAvailable: true,
    },
  );
  const firstLine = payload.review.body.split('\n').find((line) => line.includes(first.title));
  const secondLine = payload.review.body.split('\n').find((line) => line.includes(second.title));
  expect(firstLine).toContain('none reproduces this finding');
  expect(secondLine).toContain('none reproduces this finding');
  expect(payload.review.body).toContain('snapshot is incomplete');
  expect(payload.review.body).not.toContain('No CI evidence is available');
});

async function inlinePreviewFixture() {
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
  return { result, finding, snapshot, context: syntheticDiffContext(result) };
}

it('keeps the inline comment and CI messages when a suggestion field throws', async () => {
  const { result, snapshot, context } = await inlinePreviewFixture();
  const candidate = {
    get expected(): string {
      throw new Error('unavailable');
    },
    replacement: 'New notice',
  };
  const payload = renderPolicyAuditDryRun(result, snapshot, {
    ...context,
    suggestions: new Map([[0, candidate]]),
  });
  const message = 'No CI evidence is available for this review.';
  expect(payload.review.comments).toHaveLength(1);
  const comment = payload.review.comments[0];
  expect(comment).toMatchObject({ path: 'NOTICE', line: 1, side: 'RIGHT' });
  expect(comment?.body).toContain('Add a notice');
  expect(comment?.body).toContain(message);
  expect(comment?.body).not.toContain('```suggestion');
  expect(payload.review.body).toContain(message);
  expect(payload.check.output.summary).toContain(message);
});

it('includes the availability message on an eligible inline finding card', async () => {
  const { result, snapshot, context } = await inlinePreviewFixture();
  const payload = renderPolicyAuditDryRun(result, snapshot, context);
  expect(payload.review.comments).toHaveLength(1);
  expect(payload.review.comments[0]?.body).toContain(
    'No CI evidence is available for this review.',
  );
});

it('rejects matching invalid tenant bindings', async () => {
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
  for (const tenantId of ['', '   ', undefined, null, 42]) {
    expect(() =>
      renderPolicyAuditDryRun(
        { ...result, tenantId } as typeof result,
        { ...snapshot, tenantId } as typeof snapshot,
      ),
    ).toThrow('PolicyAudit publication scope mismatch');
  }
});

it('uses one captured scope and findings for validation, assessment, and rendering', async () => {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const scope = { installationId: 1, repositoryId: 2, headSha: base.headSha };
  const otherScope = { ...scope, headSha: 'b'.repeat(40) };
  let scopeReads = 0;
  const snapshot = {
    tenantId: base.tenantId,
    repository: base.repository,
    pullRequestNumber: 1,
    get scope() {
      return scopeReads++ === 0 ? scope : otherScope;
    },
    evidence: [
      {
        ...otherScope,
        findingId: 'other',
        kind: 'ci-license-report',
        tier: 1,
        outcome: 'reproduced',
        source: 'test',
        evidenceLevel: 'test_reproduced',
        evidenceRef: 'report',
      },
    ],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  expect(() => renderPolicyAuditDryRun(base, snapshot)).toThrow();
  expect(scopeReads).toBe(1);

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
  let findingReads = 0;
  const result = {
    ...base,
    get findings() {
      return findingReads++ < 3 ? [finding] : [finding, finding];
    },
  };
  const payload = renderPolicyAuditDryRun(result, { ...snapshot, scope, evidence: [] });
  expect(findingReads).toBe(1);
  expect(payload.noiseBudget.evaluated).toBe(1);
});

it('rejects matching blank repository bindings', async () => {
  const result = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const snapshot = {
    tenantId: result.tenantId,
    repository: '   ',
    pullRequestNumber: 1,
    scope: { installationId: 1, repositoryId: 2, headSha: result.headSha },
    evidence: [],
    complete: true,
    additionalCiEvidenceAvailable: true,
  };
  expect(() => renderPolicyAuditDryRun({ ...result, repository: '   ' }, snapshot)).toThrow(
    'PolicyAudit publication scope mismatch',
  );
});

it('associates evidence with the correct row even when finding IDs share a long prefix', async () => {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const prefix = 'x'.repeat(200);
  const finding = {
    id: `${prefix}1`,
    fingerprint: 'fp1',
    agentId: 'policy-audit',
    title: 'First notice',
    body: 'Add a notice',
    severity: 'medium',
    evidenceLevel: 'static_tool',
    confidence: 0.8,
    file: 'NOTICE',
    status: 'open',
    headSha: base.headSha,
  } as const;
  const other = { ...finding, id: `${prefix}2`, fingerprint: 'fp2', title: 'Second notice' };
  const scope = { installationId: 1, repositoryId: 2, headSha: base.headSha };
  const snapshot = {
    tenantId: base.tenantId,
    repository: base.repository,
    pullRequestNumber: 1,
    scope,
    evidence: [
      {
        ...scope,
        findingId: finding.id,
        kind: 'ci-license-report',
        tier: 1,
        outcome: 'reproduced',
        source: 'test',
        evidenceLevel: 'test_reproduced',
        evidenceRef: 'report',
      },
    ],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  const body = renderPolicyAuditDryRun({ ...base, findings: [finding, other] }, snapshot).review
    .body;
  const first = body.split('\n').find((line) => line.includes('First notice'));
  const second = body.split('\n').find((line) => line.includes('Second notice'));
  expect(first).toContain('Matching CI evidence supports this finding.');
  expect(second).toContain('none reproduces this finding');
});

it('preserves a non-enumerable blocking decision in the preview', async () => {
  const snapshot = {
    tenantId: 'tenant',
    repository: 'owner/repo',
    pullRequestNumber: 1,
    scope: { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) },
    evidence: [],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  const result = await runMockReview({
    tenantId: snapshot.tenantId,
    repository: snapshot.repository,
    pullRequestNumber: snapshot.pullRequestNumber,
    headSha: snapshot.scope.headSha,
    files: [
      { path: 'src/eval.ts', content: 'export const run = (value: string) => eval(value);\n' },
    ],
  });
  expect(result.decision.blocking).toBe(true);
  const get = vi.fn(() => true);
  const decision = Object.defineProperty({ ...result.decision }, 'blocking', {
    enumerable: false,
    get,
  });
  const preview = renderPolicyAuditDryRun({ ...result, decision }, snapshot);
  expect(preview.review.body).toContain('**Decision: blocking');
  expect(get).toHaveBeenCalledTimes(1);
});

it('uses a non-enumerable agentId for both the finding row and inline card', async () => {
  const { result, finding, snapshot, context } = await inlinePreviewFixture();
  const get = vi.fn(() => 'policy-audit');
  Object.defineProperty(finding, 'agentId', { enumerable: false, get });
  const { review } = renderPolicyAuditDryRun(result, snapshot, context);
  const message = 'No CI evidence is available for this review.';
  expect(review.body).toContain(`Notice<br>${message}`);
  expect(review.comments[0]?.body).toContain(message);
  expect(get).toHaveBeenCalledTimes(1);
});

it('rejects a duplicate non-enumerable finding id from another agent', async () => {
  const { result, finding, snapshot } = await inlinePreviewFixture();
  const other = { ...finding, agentId: 'security', fingerprint: 'other' };
  const get = vi.fn(() => finding.id);
  Object.defineProperty(other, 'id', { enumerable: false, get });
  expect(() =>
    renderPolicyAuditDryRun({ ...result, findings: [finding, other] }, snapshot),
  ).toThrow('Duplicate publication finding');
  expect(get).toHaveBeenCalledTimes(1);
});

it('reads a matching non-enumerable scope getter once for the preview', async () => {
  const { result, snapshot, context } = await inlinePreviewFixture();
  const { scope } = snapshot;
  const get = vi.fn(() => scope);
  Object.defineProperty(snapshot, 'scope', { enumerable: false, get });
  const { review } = renderPolicyAuditDryRun(result, snapshot, context);
  expect(review.comments[0]?.body).toContain('No CI evidence is available for this review.');
  expect(get).toHaveBeenCalledTimes(1);
});

it('uses inherited snapshot fields and getter-backed scope and evidence fields once', async () => {
  const { result, finding, snapshot, context } = await inlinePreviewFixture();
  const headSha = vi.fn(() => result.headSha);
  const findingId = vi.fn(() => finding.id);
  const scope = Object.defineProperty({ ...snapshot.scope }, 'headSha', {
    enumerable: false,
    get: headSha,
  });
  const record = Object.defineProperty(
    {
      ...snapshot.scope,
      kind: 'ci-license-report',
      tier: 1,
      outcome: 'reproduced',
      source: 'test',
      evidenceLevel: 'test_reproduced',
      evidenceRef: 'report',
    },
    'findingId',
    { get: findingId },
  );
  const input = { ...snapshot, scope, evidence: [record] };
  const inherited = Object.create(input) as typeof input;
  const { review } = renderPolicyAuditDryRun(result, inherited, context);
  expect(review.comments[0]?.body).toContain('Matching CI evidence supports this finding.');
  expect(headSha).toHaveBeenCalledTimes(1);
  expect(findingId).toHaveBeenCalledTimes(1);
});
