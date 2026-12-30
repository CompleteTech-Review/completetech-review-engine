import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  loadEvaluationCorpus,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { runEngineSmoke } from '../src/engine-smoke.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from '../src/recorded-replay.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from '../src/scoring.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

const QUALITY_CORPORA = ['behavioral-v1', 'markdown-v1'] as const;
const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const FIXED_CASE_ELAPSED_MS = 0;

const configuration: RecordedEvaluationConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'mock-reviewer',
  agentVersion: '1.0.0',
  preset: 'offline-smoke',
  presetVersion: 'v1',
  model: 'deterministic-mock',
  modelVersion: 'v1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10_000,
};

interface CorpusExecution {
  readonly name: (typeof QUALITY_CORPORA)[number];
  readonly corpus: LoadedEvaluationCorpus;
  readonly corpusDigest: string;
  readonly directScores: readonly EvaluationCaseResult[];
  readonly records: readonly RecordedEvaluationOutput[];
}

function qualitySummary(score: EvaluationCaseResult) {
  return {
    caseId: score.caseId,
    caseDigest: score.caseDigest,
    headDigest: score.headDigest,
    resultDigest: score.resultDigest,
    truePositives: score.truePositives,
    falsePositives: score.falsePositives,
    falseNegatives: score.falseNegatives,
    blockingTruePositives: score.blockingTruePositives,
    blockingFalsePositives: score.blockingFalsePositives,
    expectedFindings: score.expectedFindings,
    actualFindings: score.actualFindings,
    clean: score.clean,
    falseBlock: score.falseBlock,
    inlineComments: score.inlineComments,
    inputTokens: score.inputTokens,
    outputTokens: score.outputTokens,
  };
}

describe('mock review and recorded replay quality parity', () => {
  const configurationDigest = evaluationDocumentDigest(configuration);
  let runs: CorpusExecution[];
  let combinedCorpus: LoadedEvaluationCorpus;
  let combinedRecords: RecordedEvaluationOutput[];
  let combinedDirectScores: EvaluationCaseResult[];

  beforeAll(async () => {
    const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
    runs = [];
    for (const [corpusIndex, name] of QUALITY_CORPORA.entries()) {
      const corpus = await loadEvaluationCorpus(
        resolve(repoRoot, 'fixtures/evaluation', name),
        'manifest.json',
      );
      const corpusDigest = evaluationDocumentDigest(corpus.provenance);
      const directScores: EvaluationCaseResult[] = [];
      const records: RecordedEvaluationOutput[] = [];
      for (const [index, item] of corpus.cases.entries()) {
        const result = await runMockReview({
          tenantId: TENANT_ID,
          repository: item.repository,
          pullRequestNumber: corpusIndex * 100 + index + 1,
          headSha: evaluationHeadSha(item.headDigest),
          files: [{ path: item.path, content: item.headContent }],
        });
        const publication = composeConsolidatedReview(result);
        directScores.push(scoreEvaluationCase(item, result, publication, FIXED_CASE_ELAPSED_MS));
        records.push({
          caseId: item.id,
          caseDigest: item.caseDigest,
          headDigest: item.headDigest,
          corpusDigest,
          configurationDigest,
          result,
          publication,
          elapsedMs: FIXED_CASE_ELAPSED_MS,
        });
      }
      runs.push({ name, corpus, corpusDigest, directScores, records });
    }

    combinedCorpus = {
      id: 'smoke-combined-v1',
      revision: 'synthetic-smoke-combined-v1',
      provenance: {
        id: 'smoke-combined-v1',
        revision: 'synthetic-smoke-combined-v1',
        format: 'companion-v1+exact-matchers/v1',
        manifestDigest: evaluationDocumentDigest(
          runs.map((run) => run.corpus.provenance.manifestDigest),
        ),
        cases: runs.flatMap((run) => run.corpus.provenance.cases),
      },
      cases: runs.flatMap((run) => run.corpus.cases),
    };
    const combinedCorpusDigest = evaluationDocumentDigest(combinedCorpus.provenance);
    combinedDirectScores = runs.flatMap((run) => run.directScores);
    combinedRecords = runs.flatMap((run) =>
      run.records.map((record) => ({ ...record, corpusDigest: combinedCorpusDigest })),
    );
  }, 30_000);

  it('matches direct scoring per case and reconciles combined counts with runEngineSmoke', async () => {
    for (const run of runs) {
      const replayed = replayRecordedEvaluation(run.corpus, configuration, run.records);
      expect(replayed.outcome.status).toBe('completed');
      expect(replayed.results.map(qualitySummary)).toEqual(run.directScores.map(qualitySummary));
      expect(replayed.outcome.metrics).toEqual(aggregateEvaluationScores(run.directScores));
    }

    const combinedReplay = replayRecordedEvaluation(combinedCorpus, configuration, combinedRecords);
    const directCombined = aggregateEvaluationScores(combinedDirectScores);
    expect(combinedReplay.outcome.status).toBe('completed');
    if (combinedReplay.outcome.status !== 'completed' || combinedReplay.outcome.metrics === null) {
      throw new Error('Expected completed replay metrics');
    }
    expect(combinedReplay.results.map(qualitySummary)).toEqual(
      combinedDirectScores.map(qualitySummary),
    );
    expect(combinedReplay.outcome.metrics).toEqual(directCombined);

    const smoke = await runEngineSmoke({ budgetMs: 1000, clock: () => 10 });
    expect(smoke.elapsedMs).toBe(0);
    expect(smoke.quality.metricAvailability).toBe('available');
    expect(smoke.behavioral.cases).toEqual({
      executed: runs[0]!.corpus.cases.length,
      total: runs[0]!.corpus.cases.length,
    });
    expect(smoke.markdown.cases).toEqual({
      executed: runs[1]!.corpus.cases.length,
      total: runs[1]!.corpus.cases.length,
    });
    expect(smoke.quality.cases).toEqual({
      executed: combinedDirectScores.length,
      total: combinedDirectScores.length,
    });

    const { meanLatencyMs: _smokeLatency, ...smokeQuality } = smoke.quality.metrics;
    const { meanLatencyMs: _directLatency, ...directQuality } = directCombined;
    const { meanLatencyMs: _replayLatency, ...replayQuality } = combinedReplay.outcome.metrics;
    expect(directQuality).toEqual(smokeQuality);
    expect(replayQuality).toEqual(smokeQuality);

    // Known mock misses stay visible rather than being masked.
    expect(smokeQuality.falseNegatives).toBe(2);
    expect(smokeQuality.truePositives).toBe(0);
    expect(combinedReplay.results.every((score) => score.falseNegatives === 1)).toBe(true);
  }, 30_000);

  it('produces identical quality results when record order is reversed', () => {
    expect(combinedRecords.length).toBe(2);
    const reversed = combinedRecords.toReversed();
    expect(reversed[0]!.caseId).not.toBe(combinedRecords[0]!.caseId);

    const forwardReplay = replayRecordedEvaluation(combinedCorpus, configuration, combinedRecords);
    const reversedReplay = replayRecordedEvaluation(combinedCorpus, configuration, reversed);

    expect(reversedReplay.results.map(qualitySummary)).toEqual(
      forwardReplay.results.map(qualitySummary),
    );
    expect(reversedReplay.outcome).toEqual(forwardReplay.outcome);
  });

  it('rejects cross-wired corpus bindings and foreign records', () => {
    const [behavioral, markdown] = runs;
    expect(behavioral!.corpusDigest).not.toBe(markdown!.corpusDigest);

    // Foreign record sets cannot pass against another corpus.
    expect(() =>
      replayRecordedEvaluation(behavioral!.corpus, configuration, markdown!.records),
    ).toThrow('Recorded evaluation invalid input');
    expect(() =>
      replayRecordedEvaluation(markdown!.corpus, configuration, behavioral!.records),
    ).toThrow('Recorded evaluation invalid input');

    // Swapping corpusDigest even with a matching caseId cannot pass.
    const crossBound = behavioral!.records.map((record) => ({
      ...record,
      corpusDigest: markdown!.corpusDigest,
    }));
    expect(() => replayRecordedEvaluation(behavioral!.corpus, configuration, crossBound)).toThrow(
      'Recorded evaluation invalid input',
    );
  });

  it('rejects incomplete evidence when the last case is omitted', () => {
    for (const run of runs) {
      expect(() =>
        replayRecordedEvaluation(run.corpus, configuration, run.records.slice(0, -1)),
      ).toThrow('Recorded evaluation invalid input');
    }

    // Also prove partial non-empty evidence fails on the 2-case combined corpus.
    expect(combinedRecords.length).toBe(2);
    expect(() =>
      replayRecordedEvaluation(combinedCorpus, configuration, combinedRecords.slice(0, -1)),
    ).toThrow('Recorded evaluation invalid input');
  });
});
