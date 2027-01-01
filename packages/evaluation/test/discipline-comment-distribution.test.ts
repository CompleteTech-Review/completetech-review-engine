import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { inlineVolumeDistributionReport } from '../src/inline-volume-distribution.js';
import {
  disciplineCommentDistributionReport,
  type DisciplineCommentDistributionInput,
} from '../src/discipline-comment-distribution.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const corpus = (id = 'corpus', revision = '1', digestKey = 'corpus') => ({
  id,
  revision,
  digest: hash(digestKey),
});

const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const caseResult = (caseId: string, inlineComments: number): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash(`${caseId}:${inlineComments}`),
  status: 'completed',
  truePositives: Math.max(1, inlineComments),
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: Math.max(1, inlineComments),
  blockingFalsePositives: 0,
  expectedFindings: Math.max(1, inlineComments),
  actualFindings: Math.max(1, inlineComments),
  clean: false,
  falseBlock: false,
  inlineComments,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  config: Config = baseConfig,
  status: 'completed' | 'cancelled' | 'failed' = 'completed',
  corpusDigest = hash('corpus'),
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  } as const;
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}

const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = baseConfig.preset,
) => ({ evaluationRunId, caseId, repository, pullRequestNumber, preset });

describe('discipline comment distribution', () => {
  it('sums comments per run, normalized repository, PR and discipline including zero-comment reviews', () => {
    const r1 = receipt(1, [
      caseResult('api-1', 0),
      caseResult('api-2', 5),
      caseResult('web-1', 2),
      caseResult('web-2', 0),
    ]);
    const r2 = receipt(2, [
      caseResult('api-1', 0),
      caseResult('api-2', 0),
      caseResult('web-1', 9),
      caseResult('web-2', 3),
    ]);
    const input: DisciplineCommentDistributionInput = {
      corpus: corpus(),
      assignments: [
        { caseId: 'api-1', discipline: 'api' },
        { caseId: 'api-2', discipline: 'api' },
        { caseId: 'web-1', discipline: 'web' },
        { caseId: 'web-2', discipline: 'web' },
      ],
      runs: [
        { receipt: r1, configuration: baseConfig },
        { receipt: r2, configuration: baseConfig },
      ],
      mappings: [
        // Two cases on the same PR with different repository casing and whitespace.
        mapping(r1.runId, 'api-1', ' Example/Repo ', 10),
        mapping(r1.runId, 'api-2', 'example/repo', 10),
        // Two disciplines sharing PR 10 in run 1.
        mapping(r1.runId, 'web-1', 'EXAMPLE/REPO', 10),
        mapping(r1.runId, 'web-2', 'example/repo', 11),
        // Run 2: zero-comment api review on PR 10, noisy web review on PR 10.
        mapping(r2.runId, 'api-1', 'example/repo', 10),
        mapping(r2.runId, 'api-2', 'example/repo', 10),
        mapping(r2.runId, 'web-1', 'example/repo', 10),
        mapping(r2.runId, 'web-2', 'example/repo', 10),
      ],
    };

    const report = disciplineCommentDistributionReport(input);
    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(2);

    const api = report.groups.find((group) => group.discipline === 'api');
    const web = report.groups.find((group) => group.discipline === 'web');

    expect(api).toMatchObject({
      corpus: corpus(),
      configuration: {
        agent: baseConfig.agent,
        agentVersion: baseConfig.agentVersion,
        preset: baseConfig.preset,
        presetVersion: baseConfig.presetVersion,
        model: baseConfig.model,
        modelVersion: baseConfig.modelVersion,
      },
      configurationDigests: [r1.configurationDigest],
      completedRuns: 2,
      incompleteRuns: [],
      inlineCommentCoverage: {
        completedCases: 4,
        mappedCases: 4,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      totalInlineComments: 5,
      inlineCommentsPerMappedPr: 2.5,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineVolumeDistribution: {
        reviews: 2,
        frequencies: [
          { inlineComments: 0, reviews: 1 },
          { inlineComments: 5, reviews: 1 },
        ],
        maximum: {
          inlineComments: 5,
          pullRequests: [
            { evaluationRunId: r1.runId, repository: 'example/repo', pullRequestNumber: 10 },
          ],
        },
      },
      inlineVolumeDistributionStatus: 'measured',
    });

    expect(web).toMatchObject({
      completedRuns: 2,
      incompleteRuns: [],
      inlineCommentCoverage: {
        completedCases: 4,
        mappedCases: 4,
        unmappedCases: 0,
        distinctPullRequests: 3,
        complete: true,
      },
      totalInlineComments: 14,
      inlineCommentsPerMappedPr: 14 / 3,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineVolumeDistribution: {
        reviews: 3,
        frequencies: [
          { inlineComments: 0, reviews: 1 },
          { inlineComments: 2, reviews: 1 },
          { inlineComments: 12, reviews: 1 },
        ],
        maximum: {
          inlineComments: 12,
          pullRequests: [
            { evaluationRunId: r2.runId, repository: 'example/repo', pullRequestNumber: 10 },
          ],
        },
      },
      inlineVolumeDistributionStatus: 'measured',
    });

    // Discipline PR counts can overlap when two disciplines share a PR:
    // api has 2 PR reviews and web has 3 (total 5), while preset-level has only 3.
    const presetReport = inlineVolumeDistributionReport({
      evaluations: input.runs,
      mappings: input.mappings,
    });
    expect(presetReport.groups[0]!.inlineCommentCoverage.distinctPullRequests).toBe(3);
    expect(
      api!.inlineCommentCoverage.distinctPullRequests +
        web!.inlineCommentCoverage.distinctPullRequests,
    ).toBe(5);
    expect(api!.totalInlineComments + web!.totalInlineComments).toBe(
      presetReport.groups[0]!.totalInlineComments,
    );
  });

  it('reconciles single-discipline totals with inlineVolumeDistributionReport', () => {
    const r1 = receipt(1, [caseResult('c1', 0), caseResult('c2', 3)]);
    const r2 = receipt(2, [caseResult('c1', 4), caseResult('c2', 0)]);
    const runs = [
      { receipt: r1, configuration: baseConfig },
      { receipt: r2, configuration: baseConfig },
    ];
    const mappings = [
      mapping(r1.runId, 'c1', 'Org/Repo', 1),
      mapping(r1.runId, 'c2', 'org/repo', 1),
      mapping(r2.runId, 'c1', 'org/repo', 2),
      mapping(r2.runId, 'c2', 'org/repo', 3),
    ];

    const disciplineReport = disciplineCommentDistributionReport({
      corpus: corpus(),
      assignments: [
        { caseId: 'c1', discipline: 'security' },
        { caseId: 'c2', discipline: 'security' },
      ],
      runs,
      mappings,
    });
    const presetReport = inlineVolumeDistributionReport({ evaluations: runs, mappings });

    expect(disciplineReport.groups).toHaveLength(1);
    const dGroup = disciplineReport.groups[0]!;
    const pGroup = presetReport.groups[0]!;
    expect(dGroup.completedRuns).toBe(pGroup.completedRuns);
    expect(dGroup.inlineCommentCoverage).toEqual(pGroup.inlineCommentCoverage);
    expect(dGroup.totalInlineComments).toBe(pGroup.totalInlineComments);
    expect(dGroup.inlineCommentsPerMappedPr).toBe(pGroup.inlineCommentsPerMappedPr);
    expect(dGroup.inlineCommentsPerMappedPrStatus).toBe(pGroup.inlineCommentsPerMappedPrStatus);
    expect(dGroup.inlineVolumeDistribution).toEqual(pGroup.inlineVolumeDistribution);
    expect(dGroup.inlineVolumeDistributionStatus).toBe(pGroup.inlineVolumeDistributionStatus);
  });

  it('deduplicates repeated receipts and preserves incomplete runs without measuring them', () => {
    const completed = receipt(1, [caseResult('a', 3)]);
    const replayed: EvaluationReceipt = { ...completed, replayed: true };
    const failed = receipt(2, [caseResult('a', 99)], baseConfig, 'failed');
    const cancelled = receipt(3, [caseResult('a', 50)], baseConfig, 'cancelled');

    const report = disciplineCommentDistributionReport({
      corpus: corpus(),
      assignments: [{ caseId: 'a', discipline: 'api' }],
      runs: [
        { receipt: completed, configuration: baseConfig },
        { receipt: replayed, configuration: baseConfig },
        { receipt: failed, configuration: baseConfig },
        { receipt: cancelled, configuration: baseConfig },
      ],
      mappings: [mapping(completed.runId, 'a', 'example/repo', 7)],
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      incompleteRuns: [
        { runId: failed.runId, status: 'failed' },
        { runId: cancelled.runId, status: 'cancelled' },
      ],
      inlineCommentCoverage: {
        completedCases: 1,
        mappedCases: 1,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      totalInlineComments: 3,
      inlineVolumeDistribution: {
        reviews: 1,
        frequencies: [{ inlineComments: 3, reviews: 1 }],
      },
      inlineVolumeDistributionStatus: 'measured',
    });
  });

  it('keeps distinct agent, preset and model versions in separate groups', () => {
    const v1 = receipt(1, [caseResult('a', 1)], baseConfig);
    const agentV2Config: Config = { ...baseConfig, agentVersion: '2' };
    const v2 = receipt(2, [caseResult('a', 4)], agentV2Config);
    const presetV2Config: Config = { ...baseConfig, presetVersion: '2' };
    const v3 = receipt(3, [caseResult('a', 7)], presetV2Config);
    const modelV2Config: Config = { ...baseConfig, modelVersion: '2' };
    const v4 = receipt(4, [caseResult('a', 10)], modelV2Config);

    const report = disciplineCommentDistributionReport({
      corpus: corpus('eval-corpus', 'r2', 'corpus'),
      assignments: [{ caseId: 'a', discipline: 'api' }],
      runs: [
        { receipt: v1, configuration: baseConfig },
        { receipt: v2, configuration: agentV2Config },
        { receipt: v3, configuration: presetV2Config },
        { receipt: v4, configuration: modelV2Config },
      ],
      mappings: [
        mapping(v1.runId, 'a', 'example/repo', 1),
        mapping(v2.runId, 'a', 'example/repo', 1),
        mapping(v3.runId, 'a', 'example/repo', 1),
        mapping(v4.runId, 'a', 'example/repo', 1),
      ],
    });

    expect(report.groups).toHaveLength(4);
    expect(report.groups.map((g) => g.corpus)).toEqual(
      Array(4).fill(corpus('eval-corpus', 'r2', 'corpus')),
    );
    expect(report.groups.map((g) => g.totalInlineComments)).toEqual([1, 10, 7, 4]);
  });

  it('withholds a complete distribution for an incompletely mapped discipline group while measuring complete ones', () => {
    const r = receipt(1, [caseResult('api-1', 2), caseResult('api-2', 4), caseResult('web-1', 6)]);
    const report = disciplineCommentDistributionReport({
      corpus: corpus(),
      assignments: [
        { caseId: 'api-1', discipline: 'api' },
        { caseId: 'api-2', discipline: 'api' },
        { caseId: 'web-1', discipline: 'web' },
      ],
      runs: [{ receipt: r, configuration: baseConfig }],
      mappings: [
        mapping(r.runId, 'api-1', 'example/repo', 1),
        mapping(r.runId, 'web-1', 'example/repo', 1),
      ],
    });

    const api = report.groups.find((g) => g.discipline === 'api');
    const web = report.groups.find((g) => g.discipline === 'web');

    expect(api).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
      inlineVolumeDistribution: null,
      inlineVolumeDistributionStatus: 'not_measured',
    });
    expect(web).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 1,
        mappedCases: 1,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 6,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineVolumeDistribution: {
        reviews: 1,
        frequencies: [{ inlineComments: 6, reviews: 1 }],
      },
      inlineVolumeDistributionStatus: 'measured',
    });
  });

  it('rejects contradictory assignments, corpus mismatches and conflicting receipts', () => {
    const r = receipt(1, [caseResult('a', 1)]);
    expect(() =>
      disciplineCommentDistributionReport({
        corpus: corpus(),
        assignments: [
          { caseId: 'a', discipline: 'api' },
          { caseId: 'a', discipline: 'web' },
        ],
        runs: [{ receipt: r, configuration: baseConfig }],
        mappings: [mapping(r.runId, 'a', 'example/repo', 1)],
      }),
    ).toThrow('Invalid discipline receipt assignments');

    expect(() =>
      disciplineCommentDistributionReport({
        corpus: corpus('corpus', '1', 'other-corpus'),
        assignments: [{ caseId: 'a', discipline: 'api' }],
        runs: [{ receipt: r, configuration: baseConfig }],
        mappings: [mapping(r.runId, 'a', 'example/repo', 1)],
      }),
    ).toThrow('Corpus digest mismatch');

    const conflict = receipt(1, [caseResult('a', 5)]);
    expect(() =>
      disciplineCommentDistributionReport({
        corpus: corpus(),
        assignments: [{ caseId: 'a', discipline: 'api' }],
        runs: [
          { receipt: r, configuration: baseConfig },
          { receipt: conflict, configuration: baseConfig },
        ],
        mappings: [mapping(r.runId, 'a', 'example/repo', 1)],
      }),
    ).toThrow('Conflicting receipts');
  });

  it('produces identical output regardless of input ordering', () => {
    const r1 = receipt(1, [caseResult('a', 1), caseResult('b', 2)]);
    const r2 = receipt(2, [caseResult('a', 0), caseResult('b', 3)]);
    const base: DisciplineCommentDistributionInput = {
      corpus: corpus(),
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'web' },
      ],
      runs: [
        { receipt: r1, configuration: baseConfig },
        { receipt: r2, configuration: baseConfig },
      ],
      mappings: [
        mapping(r1.runId, 'a', 'org/repo', 1),
        mapping(r1.runId, 'b', 'org/repo', 1),
        mapping(r2.runId, 'a', 'org/repo', 2),
        mapping(r2.runId, 'b', 'org/repo', 2),
      ],
    };
    expect(disciplineCommentDistributionReport(base)).toEqual(
      disciplineCommentDistributionReport({
        corpus: base.corpus,
        assignments: [...base.assignments].reverse(),
        runs: [...base.runs].reverse(),
        mappings: [...base.mappings].reverse(),
      }),
    );
  });

  it('does not invoke inherited custom iteration on caller-owned arrays', () => {
    const r = receipt(1, [caseResult('a', 2)]);
    const runs = [{ receipt: r, configuration: baseConfig }];
    const mappings = [mapping(r.runId, 'a', 'example/repo', 1)];
    const poison = Object.create(Array.prototype, {
      [Symbol.iterator]: {
        value: () => {
          throw new Error('Iterator must not be called');
        },
      },
    });
    Object.setPrototypeOf(runs, poison);
    Object.setPrototypeOf(mappings, poison);

    const report = disciplineCommentDistributionReport({
      corpus: corpus(),
      assignments: [{ caseId: 'a', discipline: 'api' }],
      runs,
      mappings,
    });
    expect(report.groups[0]!.totalInlineComments).toBe(2);
  });
});
