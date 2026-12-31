import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  findingLabelKey,
  indexLineCorrespondences,
  PIPELINE_SARIF_CHANGE_CORPUS_ID,
  PIPELINE_SARIF_CHANGE_CORPUS_VERSION,
  PIPELINE_SARIF_REPLAY_COMMAND,
  replayPipelineSarifChangeCase,
  scoreOneToOne,
  toolComparisonKey,
  validatePipelineSarifChangeCorpus,
  type PipelineSarifChangeCorpus,
  type PipelineSarifFindingLabel,
  type PipelineSarifToolComparison,
} from '../src/pipeline-sarif-change-corpus.js';

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-sarif-change-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'inserted-line-same-rule',
  'adjacent-repeated-rules',
  'shared-rule-id-different-tools',
  'repaired-finding',
  'clean-input',
  'changed-tool-version',
  'unmatched-line-correspondence',
  'failed-tool-comparison',
] as const;

function loadCorpus(): PipelineSarifChangeCorpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as PipelineSarifChangeCorpus;
  validatePipelineSarifChangeCorpus(corpus);
  expect(corpus.corpusId).toBe(PIPELINE_SARIF_CHANGE_CORPUS_ID);
  expect(corpus.checkerVersion).toBe(PIPELINE_SARIF_CHANGE_CORPUS_VERSION);
  expect(corpus.evidenceLevel).toBe('static_tool');
  expect(corpus.isProductionFloor).toBe(false);
  expect(corpus.replayCommand).toBe(PIPELINE_SARIF_REPLAY_COMMAND);
  expect(corpus.cases.map((entry) => entry.id)).toEqual([...REQUIRED_CASE_IDS]);
  return corpus;
}

describe('PipelineGuard SARIF change corpus v1', () => {
  it('replays every case through runPipelinePackReports and scores independent labels one to one', async () => {
    const corpus = loadCorpus();
    const expectedScored: PipelineSarifFindingLabel[] = [];
    const actualScored: PipelineSarifFindingLabel[] = [];
    const expectedInconclusive: PipelineSarifFindingLabel[] = [];
    const actualInconclusive: PipelineSarifFindingLabel[] = [];
    const expectedComparisons: PipelineSarifToolComparison[] = [];
    const actualComparisons: PipelineSarifToolComparison[] = [];

    for (const entry of corpus.cases) {
      const replay = await replayPipelineSarifChangeCase(entry);
      expect(replay.evidenceLevel).toBe('static_tool');

      const caseExpectedScored = entry.expectedFindings.filter(
        (item) => item.status !== 'inconclusive',
      );
      const caseActualScored = replay.findings.filter((item) => item.status !== 'inconclusive');
      const caseExpectedInconclusive = entry.expectedFindings.filter(
        (item) => item.status === 'inconclusive',
      );
      const caseActualInconclusive = replay.findings.filter(
        (item) => item.status === 'inconclusive',
      );

      expect(
        scoreOneToOne(caseExpectedScored, caseActualScored, findingLabelKey),
        `${entry.id}: scored findings`,
      ).toMatchObject({
        truePositives: caseExpectedScored.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expect(
        scoreOneToOne(caseExpectedInconclusive, caseActualInconclusive, findingLabelKey),
        `${entry.id}: inconclusive findings`,
      ).toMatchObject({
        truePositives: caseExpectedInconclusive.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expect(
        scoreOneToOne(entry.expectedToolComparisons, replay.toolComparisons, toolComparisonKey),
        `${entry.id}: tool comparisons`,
      ).toMatchObject({
        truePositives: entry.expectedToolComparisons.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expectedScored.push(...caseExpectedScored);
      actualScored.push(...caseActualScored);
      expectedInconclusive.push(...caseExpectedInconclusive);
      actualInconclusive.push(...caseActualInconclusive);
      expectedComparisons.push(...entry.expectedToolComparisons);
      actualComparisons.push(...replay.toolComparisons);
    }

    expect(scoreOneToOne(expectedScored, actualScored, findingLabelKey)).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedInconclusive, actualInconclusive, findingLabelKey)).toMatchObject({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(scoreOneToOne(expectedComparisons, actualComparisons, toolComparisonKey)).toMatchObject({
      truePositives: 13,
      falsePositives: 0,
      falseNegatives: 0,
    });

    expect(actualScored.filter((item) => item.status === 'new')).toHaveLength(3);
    expect(actualScored.filter((item) => item.status === 'carried')).toHaveLength(4);
    expect(actualScored.filter((item) => item.status === 'repaired')).toHaveLength(1);
    expect(actualInconclusive.map((item) => item.reason).sort()).toEqual([
      'base_failed',
      'tool_version_mismatch',
      'unmapped_line',
      'unmapped_line',
    ]);
    expect(
      actualComparisons
        .filter((item) => item.status === 'inconclusive')
        .map((c) => c.reason)
        .sort(),
    ).toEqual(['base_failed', 'tool_version_mismatch']);
  });

  it('keeps tool-version and execution-failure comparisons inconclusive without losing sibling comparisons', async () => {
    const corpus = loadCorpus();

    const versionCase = corpus.cases.find((item) => item.id === 'changed-tool-version')!;
    const versionReplay = await replayPipelineSarifChangeCase(versionCase);
    expect(versionReplay.findings).toEqual(versionCase.expectedFindings);
    expect(versionReplay.toolComparisons).toEqual([
      {
        caseId: 'changed-tool-version',
        toolId: 'actionlint',
        status: 'inconclusive',
        reason: 'tool_version_mismatch',
        baseVersion: '1.7.7',
        headVersion: '1.7.8',
      },
      {
        caseId: 'changed-tool-version',
        toolId: 'zizmor',
        status: 'compared',
        baseVersion: '1.12.1',
        headVersion: '1.12.1',
      },
    ]);

    const failedCase = corpus.cases.find((item) => item.id === 'failed-tool-comparison')!;
    const failedReplay = await replayPipelineSarifChangeCase(failedCase);
    expect(failedReplay.findings).toEqual(failedCase.expectedFindings);
    expect(failedReplay.toolComparisons).toEqual([
      {
        caseId: 'failed-tool-comparison',
        toolId: 'actionlint',
        status: 'compared',
        baseVersion: '1.7.7',
        headVersion: '1.7.7',
      },
      {
        caseId: 'failed-tool-comparison',
        toolId: 'zizmor',
        status: 'inconclusive',
        reason: 'base_failed',
        baseVersion: '1.12.1',
        headVersion: '1.12.1',
        baseFailureReason: 'execution_failed',
      },
    ]);
  });

  it('makes a perturbed independent label fail exact one-to-one scoring', async () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'shared-rule-id-different-tools')!;
    const replay = await replayPipelineSarifChangeCase(entry);
    const wrongLabels = entry.expectedFindings.map((label, index) =>
      index === 1 ? { ...label, status: 'carried' as const } : label,
    );
    expect(scoreOneToOne(wrongLabels, replay.findings, findingLabelKey)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('rejects non-one-to-one or invalid line correspondences', () => {
    expect(() =>
      indexLineCorrespondences([
        { path: '.github/workflows/ci.yml', baseLine: 4, headLine: 5 },
        { path: '.github/workflows/ci.yml', baseLine: 4, headLine: 6 },
      ]),
    ).toThrow();
    expect(() =>
      indexLineCorrespondences([
        { path: '.github/workflows/ci.yml', baseLine: 4, headLine: 5 },
        { path: '.github/workflows/ci.yml', baseLine: 5, headLine: 5 },
      ]),
    ).toThrow();
    expect(() =>
      indexLineCorrespondences([
        { path: '.github/workflows/ci.yml', baseLine: null, headLine: null },
      ]),
    ).toThrow();
    expect(() =>
      indexLineCorrespondences([{ path: '../outside.yml', baseLine: 1, headLine: 1 }]),
    ).toThrow();
    expect(() =>
      indexLineCorrespondences([{ path: '.github/workflows/ci.yml', baseLine: 0, headLine: 1 }]),
    ).toThrow();
  });

  it('retains base findings when head fails or is missing, and handles failures on both sides', async () => {
    const corpus = loadCorpus();
    const baseCase = corpus.cases.find((item) => item.id === 'inserted-line-same-rule')!;
    const sibling = corpus.cases
      .find((item) => item.id === 'clean-input')!
      .head.tools.find((tool) => tool.toolId === 'zizmor')!;
    for (const headTools of [
      baseCase.head.tools.map((tool) => ({ ...tool, report: { status: 'failed' as const } })),
      [sibling],
    ]) {
      const replay = await replayPipelineSarifChangeCase({
        ...baseCase,
        head: { ...baseCase.head, tools: headTools },
      });
      expect(replay.findings).toEqual([
        {
          ...baseCase.expectedFindings[1],
          startLine: 4,
          endLine: 4,
          status: 'inconclusive',
          change: 'base_only',
          reason: 'head_failed',
        },
      ]);
      expect(replay.toolComparisons[0]?.reason).toBe('head_failed');
    }
    const failed = { status: 'failed' as const };
    const replay = await replayPipelineSarifChangeCase({
      ...baseCase,
      base: {
        ...baseCase.base,
        tools: baseCase.base.tools.map((tool) => ({ ...tool, report: failed })),
      },
      head: {
        ...baseCase.head,
        tools: baseCase.head.tools.map((tool) => ({ ...tool, report: failed })),
      },
    });
    expect(replay.findings).toEqual([]);
    expect(replay.toolComparisons[0]?.reason).toBe('both_failed');
  });

  it('keeps configuration mismatches inconclusive instead of attributing findings', async () => {
    const corpus = loadCorpus();
    const baseCase = corpus.cases.find((item) => item.id === 'inserted-line-same-rule')!;
    const modified = {
      ...baseCase,
      head: {
        ...baseCase.head,
        tools: baseCase.head.tools.map((tool) => ({
          ...tool,
          configurationRef: 'pipeline-guard-actionlint-alt',
        })),
      },
    };
    const replay = await replayPipelineSarifChangeCase(modified);
    expect(replay.findings).toEqual([
      {
        ...baseCase.expectedFindings[1],
        startLine: 4,
        endLine: 4,
        status: 'inconclusive',
        change: 'base_only',
        reason: 'configuration_mismatch',
      },
      ...baseCase.expectedFindings.map((finding) => ({
        ...finding,
        status: 'inconclusive',
        reason: 'configuration_mismatch',
      })),
    ]);
    expect(replay.toolComparisons).toEqual([
      {
        caseId: baseCase.id,
        toolId: 'actionlint',
        status: 'inconclusive',
        reason: 'configuration_mismatch',
        baseVersion: '1.7.7',
        headVersion: '1.7.7',
      },
    ]);
  });
});
