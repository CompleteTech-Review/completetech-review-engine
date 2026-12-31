import { describe, expect, it, vi } from 'vitest';
import { runPipelinePackReports, type PipelinePackOutcome } from '../src/pipeline-pack.js';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
} from '../src/pipeline-run-history.js';
import {
  PipelineWorkflowSourceCoverageError,
  projectPipelineWorkflowSourceCoverage,
} from '../src/pipeline-workflow-source-coverage.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const HEAD_SHA = 'a'.repeat(40);
const OTHER_HEAD_SHA = 'c'.repeat(40);
const REPOSITORY_ID = 42;
const OTHER_REPOSITORY_ID = 99;

const BASE_BINDING = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: HEAD_SHA,
};

const BASE_SNAPSHOT = {
  tenantId: BASE_BINDING.tenantId,
  reviewRunId: BASE_BINDING.reviewRunId,
  headSha: HEAD_SHA,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};

interface SyntheticFinding {
  ruleId: string;
  path: string;
  startLine?: number;
  message?: string;
}

function makeSarifBytes(
  toolName: 'actionlint' | 'zizmor' | 'hadolint',
  version: string,
  findings: readonly SyntheticFinding[],
): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolName, version } },
          results: findings.map((finding) => ({
            ruleId: finding.ruleId,
            level: 'warning',
            message: { text: finding.message ?? `${toolName} finding` },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: finding.path },
                  region: { startLine: finding.startLine ?? 1 },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

function makeNormalized(
  toolName: 'actionlint' | 'zizmor' | 'hadolint',
  version: string,
  findings: readonly SyntheticFinding[],
): NormalizedSarif {
  return normalizeSarif(makeSarifBytes(toolName, version, findings), {
    toolName,
    toolVersion: version,
    tier: 0,
  });
}

async function runPack(
  findingsByTool: Partial<
    Record<'actionlint' | 'zizmor' | 'hadolint', readonly SyntheticFinding[]>
  >,
  options?: {
    headSha?: string;
    failTools?: readonly ('actionlint' | 'zizmor' | 'hadolint')[];
    toolIds?: readonly ('actionlint' | 'zizmor' | 'hadolint')[];
  },
): Promise<PipelinePackOutcome[]> {
  const toolIds = options?.toolIds ?? (['actionlint', 'zizmor', 'hadolint'] as const);
  const headSha = options?.headSha ?? HEAD_SHA;
  const failSet = new Set(options?.failTools ?? []);
  const request = {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        toolIds.map((id) => [id, { version: '1.2.3', normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: { ...BASE_SNAPSHOT, headSha },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: toolIds.map((toolId, index) => ({
      toolId,
      version: '1.2.3',
      configurationRef: 'pipelineguard-default',
      binding: {
        ...BASE_BINDING,
        headSha,
        artifactId:
          `${index + 3}`.repeat(8) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(4) +
          '-' +
          `${index + 3}`.repeat(12),
      },
    })),
  };

  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
    const toolId = input.toolId as 'actionlint' | 'zizmor' | 'hadolint';
    if (failSet.has(toolId)) {
      return { status: 'failed' };
    }
    return {
      status: 'succeeded',
      report: makeSarifBytes(toolId, input.version, findingsByTool[toolId] ?? []),
    };
  });

  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );

  return runPipelinePackReports(request, { execute, ingest });
}

function makeRunRecord(
  overrides: Partial<PipelineRunHistoryRecord> & { workflowId: string; runId: number },
): PipelineRunHistoryRecord {
  return {
    repositoryId: REPOSITORY_ID,
    headSha: HEAD_SHA,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

describe('PipelineGuard workflow source coverage', () => {
  it('shows two changed workflows with both static analysis and Actions history while preserving static_tool', async () => {
    const outcomes = await runPack({
      actionlint: [{ ruleId: 'shellcheck', path: '.github/workflows/ci.yml', startLine: 12 }],
      zizmor: [{ ruleId: 'unpinned-uses', path: '.github/workflows/release.yml', startLine: 20 }],
      hadolint: [{ ruleId: 'DL3008', path: 'Dockerfile', startLine: 4 }],
    });

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml', '.github/workflows/release.yml', 'Dockerfile'],
      workflowMappings: [
        { workflowId: 'ci', path: '.github/workflows/ci.yml' },
        { workflowId: 'release', path: '.github/workflows/release.yml' },
      ],
      packOutcomes: outcomes,
      staticReports: [
        {
          toolId: 'actionlint',
          coveredFiles: ['.github/workflows/ci.yml', '.github/workflows/release.yml'],
        },
        {
          toolId: 'zizmor',
          coveredFiles: ['.github/workflows/ci.yml', '.github/workflows/release.yml'],
        },
      ],
      runHistory: {
        records: [
          makeRunRecord({ workflowId: 'ci', runId: 101 }),
          makeRunRecord({ workflowId: 'release', runId: 102, conclusion: 'failure' }),
        ],
      },
    });

    expect(result.testReproductionInferred).toBe(false);
    expect(result.workflows).toHaveLength(2);

    const ci = result.workflows[0]!;
    expect(ci.path).toBe('.github/workflows/ci.yml');
    expect(ci.ownership).toBe('mapped');
    expect(ci.workflowId).toBe('ci');
    expect(ci.staticAnalysis.status).toBe('covered');
    expect(ci.staticAnalysis.actionlint).toMatchObject({
      status: 'covered',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      findingCount: 1,
      explicitFileCoverage: true,
    });
    expect(ci.staticAnalysis.zizmor).toMatchObject({
      status: 'covered',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      findingCount: 0,
      explicitFileCoverage: true,
    });
    expect(ci.history).toMatchObject({
      status: 'completed',
      hasObservedRuns: true,
      runCount: 1,
      completedRunCount: 1,
      pendingRunCount: 0,
    });
    expect(ci.hasStaticAndHistory).toBe(true);
    expect(ci.testReproductionInferred).toBe(false);

    const release = result.workflows[1]!;
    expect(release.path).toBe('.github/workflows/release.yml');
    expect(release.staticAnalysis.status).toBe('covered');
    expect(release.history.status).toBe('completed');
    expect(release.history.runs[0]?.conclusion).toBe('failure');
    expect(release.hasStaticAndHistory).toBe(true);

    expect(result.hadolint.dockerfileObservations).toHaveLength(1);
    expect(result.hadolint.dockerfileObservations[0]).toMatchObject({
      path: 'Dockerfile',
      isDockerfile: true,
      isChangedFile: true,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });
    expect(result.hadolint.nonDockerfileObservations).toHaveLength(0);
  });

  it('requires explicit file coverage for a successful empty report', async () => {
    const outcomes = await runPack({ actionlint: [], zizmor: [] });

    const unconfirmed = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 201 })] },
    });

    expect(unconfirmed.workflows[0]!.staticAnalysis.actionlint.status).toBe('unconfirmed');
    expect(unconfirmed.workflows[0]!.staticAnalysis.zizmor.status).toBe('unconfirmed');
    expect(unconfirmed.workflows[0]!.staticAnalysis.status).toBe('missing');
    expect(unconfirmed.workflows[0]!.history.status).toBe('completed');
    expect(unconfirmed.workflows[0]!.hasStaticAndHistory).toBe(false);

    const confirmed = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      staticReports: [
        { toolId: 'actionlint', coveredFiles: ['.github/workflows/ci.yml'] },
        { toolId: 'zizmor', coveredFiles: ['.github/workflows/ci.yml'] },
      ],
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 201 })] },
    });

    expect(confirmed.workflows[0]!.staticAnalysis.actionlint.status).toBe('covered');
    expect(confirmed.workflows[0]!.staticAnalysis.zizmor.status).toBe('covered');
    expect(confirmed.workflows[0]!.hasStaticAndHistory).toBe(true);
  });

  it('does not let matching history fill a failed tool slot on partial reports', async () => {
    const outcomes = await runPack(
      { actionlint: [{ ruleId: 'syntax', path: '.github/workflows/ci.yml' }] },
      { failTools: ['zizmor'] },
    );

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 301 })] },
    });

    const wf = result.workflows[0]!;
    expect(wf.staticAnalysis.actionlint.status).toBe('covered');
    expect(wf.staticAnalysis.zizmor).toMatchObject({
      status: 'failed',
      reason: 'execution_failed',
      source: null,
      evidenceLevel: null,
    });
    expect(wf.staticAnalysis.status).toBe('partial');
    expect(wf.history.status).toBe('completed');
    expect(wf.hasStaticAndHistory).toBe(false);
  });

  it('handles a renamed workflow path using only the trusted current mapping', async () => {
    const outcomes = await runPack({
      actionlint: [{ ruleId: 'syntax', path: '.github/workflows/ci-v2.yml' }],
      zizmor: [{ ruleId: 'perms', path: '.github/workflows/ci-v2.yml' }],
    });

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci-v1.yml', '.github/workflows/ci-v2.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci-v2.yml' }],
      packOutcomes: outcomes,
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 401 })] },
    });

    const oldPath = result.workflows.find((w) => w.path === '.github/workflows/ci-v1.yml')!;
    expect(oldPath.ownership).toBe('unmapped');
    expect(oldPath.history.status).toBe('unmapped');
    expect(oldPath.hasStaticAndHistory).toBe(false);

    const newPath = result.workflows.find((w) => w.path === '.github/workflows/ci-v2.yml')!;
    expect(newPath.ownership).toBe('mapped');
    expect(newPath.workflowId).toBe('ci');
    expect(newPath.history.status).toBe('completed');
    expect(newPath.hasStaticAndHistory).toBe(true);
  });

  it('marks ambiguous ownership without guessing history for either conflict shape', async () => {
    const outcomes = await runPack({ actionlint: [], zizmor: [] });
    const paths = [
      '.github/workflows/shared.yml',
      '.github/workflows/dup-a.yml',
      '.github/workflows/dup-b.yml',
      '.github/workflows/ok.yml',
    ];

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: paths,
      workflowMappings: [
        { workflowId: 'id-1', path: '.github/workflows/shared.yml' },
        { workflowId: 'id-2', path: '.github/workflows/shared.yml' },
        { workflowId: 'shared-id', path: '.github/workflows/dup-a.yml' },
        { workflowId: 'shared-id', path: '.github/workflows/dup-b.yml' },
        { workflowId: 'ok', path: '.github/workflows/ok.yml' },
      ],
      packOutcomes: outcomes,
      staticReports: [
        { toolId: 'actionlint', coveredFiles: paths },
        { toolId: 'zizmor', coveredFiles: paths },
      ],
      runHistory: {
        records: [
          makeRunRecord({ workflowId: 'id-1', runId: 501 }),
          makeRunRecord({ workflowId: 'shared-id', runId: 502 }),
          makeRunRecord({ workflowId: 'ok', runId: 503 }),
        ],
      },
    });

    const shared = result.workflows.find((w) => w.path === '.github/workflows/shared.yml')!;
    expect(shared.ownership).toBe('ambiguous');
    expect(shared.workflowIds).toEqual(['id-1', 'id-2']);
    expect(shared.history.status).toBe('ambiguous');
    expect(shared.hasStaticAndHistory).toBe(false);

    const dupA = result.workflows.find((w) => w.path === '.github/workflows/dup-a.yml')!;
    expect(dupA.ownership).toBe('ambiguous');
    expect(dupA.history.status).toBe('ambiguous');
    expect(dupA.hasStaticAndHistory).toBe(false);

    const dupB = result.workflows.find((w) => w.path === '.github/workflows/dup-b.yml')!;
    expect(dupB.ownership).toBe('ambiguous');
    expect(dupB.history.status).toBe('ambiguous');
    expect(dupB.hasStaticAndHistory).toBe(false);

    const ok = result.workflows.find((w) => w.path === '.github/workflows/ok.yml')!;
    expect(ok.ownership).toBe('mapped');
    expect(ok.history.status).toBe('completed');
    expect(ok.hasStaticAndHistory).toBe(true);
  });

  it('keeps pending reruns separate from static analysis coverage and never infers reproduction', async () => {
    const outcomes = await runPack({
      actionlint: [{ ruleId: 'style', path: '.github/workflows/ci.yml' }],
      zizmor: [],
    });

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      staticReports: [{ toolId: 'zizmor', coveredFiles: ['.github/workflows/ci.yml'] }],
      runHistory: {
        records: [
          makeRunRecord({
            workflowId: 'ci',
            runId: 601,
            attempt: 1,
            status: 'completed',
            conclusion: 'success',
          }),
          makeRunRecord({
            workflowId: 'ci',
            runId: 601,
            attempt: 2,
            status: 'in_progress',
            conclusion: null,
          }),
        ],
      },
    });

    const wf = result.workflows[0]!;
    expect(wf.staticAnalysis.status).toBe('covered');
    expect(wf.history.status).toBe('pending');
    expect(wf.history.pendingRunCount).toBe(1);
    expect(wf.history.completedRunCount).toBe(0);
    expect(wf.history.runs[0]?.latestAttempt.attempt).toBe(2);
    expect(wf.hasStaticAndHistory).toBe(true);
    expect(wf.testReproductionInferred).toBe(false);
  });

  it('excludes unrelated head reports and run records and rejects wrong-repository runs', async () => {
    const current = await runPack(
      { actionlint: [{ ruleId: 'r1', path: '.github/workflows/ci.yml' }] },
      { toolIds: ['actionlint'] },
    );
    const staleZizmor = await runPack(
      { zizmor: [{ ruleId: 'r2', path: '.github/workflows/ci.yml' }] },
      { toolIds: ['zizmor'], headSha: OTHER_HEAD_SHA },
    );

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: [...current, ...staleZizmor],
      runHistory: {
        records: [makeRunRecord({ workflowId: 'ci', runId: 701, headSha: OTHER_HEAD_SHA })],
      },
    });

    expect(result.ignoredOtherHeadToolCount).toBe(1);
    expect(result.ignoredOtherHeadRunCount).toBe(1);
    expect(result.workflows[0]!.staticAnalysis.actionlint.status).toBe('covered');
    expect(result.workflows[0]!.staticAnalysis.zizmor.status).toBe('wrong_head');
    expect(result.workflows[0]!.history.status).toBe('missing');
    expect(result.workflows[0]!.hasStaticAndHistory).toBe(false);

    expect(() =>
      projectPipelineWorkflowSourceCoverage({
        scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
        changedPaths: ['.github/workflows/ci.yml'],
        workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
        packOutcomes: current,
        runHistory: {
          records: [
            makeRunRecord({ workflowId: 'ci', runId: 702, repositoryId: OTHER_REPOSITORY_ID }),
          ],
        },
      }),
    ).toThrow(PipelineRunHistoryError);
  });

  it('keeps truncated Actions history incomplete', async () => {
    const outcomes = await runPack({ actionlint: [], zizmor: [] });

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      staticReports: [
        { toolId: 'actionlint', coveredFiles: ['.github/workflows/ci.yml'] },
        { toolId: 'zizmor', coveredFiles: ['.github/workflows/ci.yml'] },
      ],
      runHistory: {
        truncated: true,
        records: [makeRunRecord({ workflowId: 'ci', runId: 801 })],
      },
    });

    expect(result.workflows[0]!.staticAnalysis.status).toBe('covered');
    expect(result.workflows[0]!.history.status).toBe('incomplete');
    expect(result.workflows[0]!.hasStaticAndHistory).toBe(false);
  });

  it('keeps Hadolint observations attached to Dockerfiles and never fills workflow slots', async () => {
    const outcomes = await runPack({
      actionlint: [],
      zizmor: [],
      hadolint: [
        { ruleId: 'DL3006', path: 'apps/api/Dockerfile' },
        { ruleId: 'DL3007', path: '.github/workflows/ci.yml' },
      ],
    });

    const result = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['apps/api/Dockerfile', '.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 901 })] },
    });

    expect(result.hadolint.dockerfileObservations).toHaveLength(1);
    expect(result.hadolint.dockerfileObservations[0]).toMatchObject({
      path: 'apps/api/Dockerfile',
      isDockerfile: true,
      isChangedFile: true,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });
    expect(result.hadolint.nonDockerfileObservations).toHaveLength(1);
    expect(result.hadolint.nonDockerfileObservations[0]).toMatchObject({
      path: '.github/workflows/ci.yml',
      isDockerfile: false,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });

    // Hadolint findings must not satisfy actionlint or zizmor coverage.
    expect(result.workflows[0]!.staticAnalysis.actionlint.status).toBe('unconfirmed');
    expect(result.workflows[0]!.staticAnalysis.zizmor.status).toBe('unconfirmed');
    expect(result.workflows[0]!.hasStaticAndHistory).toBe(false);
  });

  it('rejects duplicate tools and accepts normalized fixtures via staticReports', async () => {
    const outcomes = await runPack({ actionlint: [], zizmor: [] });
    const normalizedActionlint = makeNormalized('actionlint', '1.2.3', [
      { ruleId: 'deprecated-commands', path: '.github/workflows/ci.yml' },
    ]);

    const ok = projectPipelineWorkflowSourceCoverage({
      scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
      changedPaths: ['.github/workflows/ci.yml'],
      workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
      packOutcomes: outcomes,
      staticReports: [
        { toolId: 'actionlint', normalized: normalizedActionlint },
        { toolId: 'zizmor', coveredFiles: ['.github/workflows/ci.yml'] },
      ],
      runHistory: { records: [makeRunRecord({ workflowId: 'ci', runId: 1001 })] },
    });

    expect(ok.workflows[0]!.staticAnalysis.actionlint.findingCount).toBe(1);
    expect(ok.workflows[0]!.hasStaticAndHistory).toBe(true);

    expect(() =>
      projectPipelineWorkflowSourceCoverage({
        scope: { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA },
        changedPaths: ['.github/workflows/ci.yml'],
        workflowMappings: [{ workflowId: 'ci', path: '.github/workflows/ci.yml' }],
        packOutcomes: [outcomes[0]!, outcomes[0]!],
        runHistory: { records: [] },
      }),
    ).toThrow(PipelineWorkflowSourceCoverageError);
  });
});
