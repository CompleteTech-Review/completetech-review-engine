import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  mappedInlineCommentsReport,
  type EvaluationCasePullRequestMapping,
  type MappedInlineCommentsInput,
} from '../src/mapped-inline-comments.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfig: RecordedConfiguration = {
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

function caseResult(caseId: string, inlineComments: number): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`result-${caseId}-${inlineComments}`),
    status: 'completed',
    truePositives: inlineComments > 0 ? 1 : 0,
    falsePositives: inlineComments > 1 ? inlineComments - 1 : 0,
    falseNegatives: 0,
    blockingTruePositives: inlineComments > 0 ? 1 : 0,
    blockingFalsePositives: 0,
    expectedFindings: inlineComments > 0 ? 1 : 0,
    actualFindings: inlineComments,
    clean: inlineComments === 0,
    falseBlock: false,
    inlineComments,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  options: {
    configuration?: RecordedConfiguration;
    corpus?: string;
    status?: 'completed' | 'cancelled' | 'failed';
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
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
    replayed: options.replayed ?? false,
  };
}

const evaluation = (
  r: EvaluationReceipt,
  configuration = r.configuration as RecordedConfiguration,
) => ({
  receipt: r,
  configuration,
});

const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = baseConfig.preset,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

describe('mappedInlineCommentsReport input consistency', () => {
  it('rejects an evaluations collection that swaps items across iterations via Symbol.iterator', () => {
    const first = receipt(1, [caseResult('case-a', 1)]);
    const second = receipt(2, [caseResult('case-b', 9)]);
    const evaluations = [evaluation(first)];
    let iteration = 0;
    Object.defineProperty(evaluations, Symbol.iterator, {
      configurable: true,
      value() {
        iteration += 1;
        const rows = iteration === 1 ? [evaluation(first)] : [evaluation(second)];
        return rows[Symbol.iterator]();
      },
    });

    expect(() =>
      mappedInlineCommentsReport({
        evaluations,
        mappings: [mapping(first.runId, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Invalid mapped inline comments input');
    expect(iteration).toBe(0);
  });

  it('rejects a Proxy-wrapped input, evaluations array, mappings array, or row', () => {
    const r = receipt(1, [caseResult('case-a', 2)]);
    const row = evaluation(r);
    const map = mapping(r.runId, 'case-a', 'org/repo', 1);

    let reads = 0;
    const swappingEvaluations = new Proxy([row], {
      get(target, prop, receiver) {
        if (prop === '0') {
          reads += 1;
          return reads === 1 ? row : evaluation(receipt(2, [caseResult('case-a', 99)]));
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: swappingEvaluations,
        mappings: [map],
      }),
    ).toThrow('Invalid mapped inline comments input');
    expect(reads).toBe(0);

    expect(() =>
      mappedInlineCommentsReport(new Proxy({ evaluations: [row], mappings: [map] }, {})),
    ).toThrow('Invalid mapped inline comments input');

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [row],
        mappings: new Proxy([map], {}),
      }),
    ).toThrow('Invalid mapped inline comments input');

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [new Proxy(row, {})],
        mappings: [map],
      }),
    ).toThrow('Evaluation store invalid_input');
  });

  it('rejects sparse arrays in evaluations and mappings', () => {
    const r = receipt(1, [caseResult('case-a', 2)]);
    const row = evaluation(r);
    const map = mapping(r.runId, 'case-a', 'org/repo', 1);

    const sparseEvaluations = new Array<typeof row>(2);
    sparseEvaluations[0] = row;

    const sparseMappings = new Array<typeof map>(2);
    sparseMappings[0] = map;

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: sparseEvaluations,
        mappings: [map],
      }),
    ).toThrow('Invalid mapped inline comments input');

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [row],
        mappings: sparseMappings,
      }),
    ).toThrow('Invalid mapped inline comments input');
  });

  it('rejects accessor entries and extra properties without invoking getters', () => {
    const r = receipt(1, [caseResult('case-a', 2)]);
    const row = evaluation(r);
    const map = mapping(r.runId, 'case-a', 'org/repo', 1);

    let invoked = 0;
    const accessorEvaluations: Array<typeof row> = [];
    Object.defineProperty(accessorEvaluations, '0', {
      enumerable: true,
      get() {
        invoked += 1;
        return row;
      },
    });

    const accessorMappings: Array<typeof map> = [];
    Object.defineProperty(accessorMappings, '0', {
      enumerable: true,
      get() {
        invoked += 1;
        return map;
      },
    });

    const accessorInput = {} as MappedInlineCommentsInput;
    Object.defineProperty(accessorInput, 'evaluations', {
      enumerable: true,
      get() {
        invoked += 1;
        return [row];
      },
    });
    Object.defineProperty(accessorInput, 'mappings', {
      enumerable: true,
      value: [map],
    });

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: accessorEvaluations,
        mappings: [map],
      }),
    ).toThrow('Invalid mapped inline comments input');
    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [row],
        mappings: accessorMappings,
      }),
    ).toThrow('Invalid mapped inline comments input');
    expect(() => mappedInlineCommentsReport(accessorInput)).toThrow(
      'Invalid mapped inline comments input',
    );
    expect(invoked).toBe(0);

    const extraPropEvaluations = [row] as Array<typeof row> & { tag?: string };
    extraPropEvaluations.tag = 'mutated';
    expect(() =>
      mappedInlineCommentsReport({
        evaluations: extraPropEvaluations,
        mappings: [map],
      }),
    ).toThrow('Invalid mapped inline comments input');
  });

  it('snapshots plain data so mutating source rows after return cannot alter the report', () => {
    const r = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)], {
      configuration: { ...baseConfig },
    });
    const sourceEvaluations = [evaluation(r, { ...(r.configuration as RecordedConfiguration) })];
    const sourceMappings = [
      mapping(r.runId, 'case-a', 'org/repo', 10),
      mapping(r.runId, 'case-b', 'org/repo', 10),
    ];

    const report = mappedInlineCommentsReport({
      evaluations: sourceEvaluations,
      mappings: sourceMappings,
    });

    (sourceEvaluations[0]!.configuration as { modelVersion: string }).modelVersion = 'mutated';
    (sourceEvaluations[0]!.receipt.results[0] as { inlineComments: number }).inlineComments = 999;
    (sourceMappings[0] as { repository: string }).repository = 'mutated/repo';
    sourceEvaluations.length = 0;
    sourceMappings.length = 0;

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      configuration: { modelVersion: '1' },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 6,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
    });
  });

  it('validates per entry without imposing a single-document limit on the entire batch', () => {
    const evaluations = Array.from({ length: 350 }, (_, index) =>
      evaluation(receipt(index + 1, [caseResult(`case-${index}`, 1)])),
    );
    const mappings = evaluations.map((entry, index) =>
      mapping(entry.receipt.runId, `case-${index}`, 'org/repo', index + 1),
    );

    // Confirm the combined batch actually exceeds the single-document limit.
    expect(() => evaluationDocumentDigest({ evaluations, mappings })).toThrow();

    const report = mappedInlineCommentsReport({ evaluations, mappings });
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 350,
      completedCases: 350,
      totalInlineComments: 350,
      inlineCommentsPerMappedPr: 1,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineCommentCoverage: {
        completedCases: 350,
        mappedCases: 350,
        unmappedCases: 0,
        distinctPullRequests: 350,
        complete: true,
      },
    });
  });

  it('rejects malformed non-object mapping entries cleanly', () => {
    const r = receipt(1, [caseResult('case-a', 1)]);
    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [evaluation(r)],
        mappings: [null as unknown as EvaluationCasePullRequestMapping],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('verifies replay deduplication, incomplete coverage, measured zero, independent model revisions and per-run PR counting', () => {
    const modelV2: RecordedConfiguration = { ...baseConfig, modelVersion: '2' };
    const r1 = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)]);
    const r1Replay = { ...r1, replayed: true };
    const r2 = receipt(2, [caseResult('case-a', 0)]);
    const r3 = receipt(3, [caseResult('case-a', 0)], { configuration: modelV2 });
    const r4 = receipt(4, [caseResult('case-a', 3), caseResult('case-b', 1)], {
      configuration: { ...baseConfig, model: 'other-model', modelVersion: '1' },
    });

    const report = mappedInlineCommentsReport({
      evaluations: [
        evaluation(r1),
        evaluation(r1Replay),
        evaluation(r2),
        evaluation(r3),
        evaluation(r4),
      ],
      mappings: [
        // Same PR across two cases in run 1 -> 1 run/PR observation.
        mapping(r1.runId, 'case-a', 'org/repo', 42),
        mapping(r1.runId, 'case-b', 'ORG/REPO', 42),
        // Same PR in run 2 -> 2nd run/PR observation, with measured zero comments in run 2.
        mapping(r2.runId, 'case-a', 'org/repo', 42),
        // Independent model revision with measured zero.
        mapping(r3.runId, 'case-a', 'org/repo', 42),
        // Incomplete coverage: case-b is unmapped.
        mapping(r4.runId, 'case-a', 'org/repo', 7, baseConfig.preset),
      ],
    });

    expect(report.groups).toHaveLength(3);

    const standardV1 = report.groups.find(
      (g) => g.configuration.model === 'model' && g.configuration.modelVersion === '1',
    );
    expect(standardV1).toMatchObject({
      completedRuns: 2,
      completedCases: 3,
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 3,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineCommentCoverage: {
        completedCases: 3,
        mappedCases: 3,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
    });

    const standardV2 = report.groups.find(
      (g) => g.configuration.model === 'model' && g.configuration.modelVersion === '2',
    );
    expect(standardV2).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      totalInlineComments: 0,
      inlineCommentsPerMappedPr: 0,
      inlineCommentsPerMappedPrStatus: 'measured',
      inlineCommentCoverage: {
        completedCases: 1,
        mappedCases: 1,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
    });

    const otherModel = report.groups.find((g) => g.configuration.model === 'other-model');
    expect(otherModel).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      totalInlineComments: 4,
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
    });
  });
});
