import { expect, expectTypeOf, it } from 'vitest';
import {
  assessPerfLensCi,
  createPerAgentChecks,
  evaluateDocSmithCi,
  executeOfflineLargePrReview,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  buildPerfLensPrompt,
  createSnapshotRetrieval,
  projectResultHistory,
  projectVisualGuardEvidence,
  type CreatedAgentCheck,
  type OfflineLargePrSnapshot,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckOptions,
  type PerAgentCheckWriter,
} from '../src/index.js';

it('exposes DocSmith, VisualGuard, snapshot retrieval and PerfLens through the review entry point', () => {
  expect(
    evaluateDocSmithCi({
      scope: { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) },
      complete: true,
      findings: [],
      evidence: [],
    }).summary,
  ).toBe('No CI evidence available.');
  expect(PerfLensResponseSchema.parse({ findings: [] })).toEqual({ findings: [] });
  expect(PERF_LENS_FINDING_TYPES['performance-regression']).toBe('runtime_verified');
  expect(buildPerfLensPrompt('ctr-shared-pr-context-v1\n{}')).toContain('PerfLens');
  const visual = projectVisualGuardEvidence(
    { headSha: 'a'.repeat(40), fingerprint: 'f', evidenceLevel: 'static_tool' },
    [],
  );
  expect(visual.card).toContain('No matching CI evidence');
  expect(visual.evidenceLevel).toBe('static_tool');
  expect(createSnapshotRetrieval([]).list()).toEqual([]);
  expect(createSnapshotRetrieval([{ path: 'a', content: 'snapshot' }]).read('a')).toBe('snapshot');
});

it('exports result history and keeps missing current work incomplete', () => {
  expect(
    projectResultHistory({ headSha: 'a'.repeat(40), requiredAgents: ['review'], results: [] })
      .conclusion,
  ).toBe('incomplete');
});

it('exports per-agent check creation alongside the offline large PR review entrypoint', async () => {
  const headSha = 'a'.repeat(40);
  const requests: PerAgentCheckCreateRequest[] = [];
  const writer: PerAgentCheckWriter = {
    async create(request) {
      requests.push(request);
      return {
        id: 1,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
    },
  };
  const options: PerAgentCheckOptions = {
    enabled: true,
    runId: 'run-1',
    headSha,
    dashboardOrigin: 'https://app.example.test',
    specialists: [{ agentId: 'review', status: 'completed' }],
  };
  const created: readonly CreatedAgentCheck[] = await createPerAgentChecks(
    writer,
    options,
  ).create();
  expect(created).toHaveLength(1);
  expect(requests).toHaveLength(1);

  const snapshot: OfflineLargePrSnapshot = {
    headSha,
    files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const x = 1;' }],
  };
  const result = await executeOfflineLargePrReview(
    snapshot,
    { tenantId: 'tenant', repository: 'org/repo', pullRequestNumber: 1, headSha },
    10,
  );
  expect(result.mode).toBe('summary-only');
  expectTypeOf(executeOfflineLargePrReview).parameter(0).toEqualTypeOf<OfflineLargePrSnapshot>();
});

it('exports PerfLens CI assessment alongside the offline large PR review entrypoint', async () => {
  const headSha = 'a'.repeat(40);
  const assessment = assessPerfLensCi({
    scope: { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha },
    finding: { id: 'finding-1', headSha, evidenceLevel: 'model_inferred' },
    complete: true,
    evidence: [],
  });
  expect(assessment.summary).toBe('No CI evidence is available for this review.');

  const snapshot: OfflineLargePrSnapshot = {
    headSha,
    files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const x = 1;' }],
  };
  const result = await executeOfflineLargePrReview(
    snapshot,
    { tenantId: 'tenant', repository: 'org/repo', pullRequestNumber: 1, headSha },
    10,
  );
  expect(result.mode).toBe('summary-only');
});
