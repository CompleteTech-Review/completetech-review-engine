import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { replayRecordedEvaluation } from '../src/recorded-replay.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const cases: LoadedEvaluationCase[] = ['a', 'b'].map((id) => ({
  id,
  caseDigest: hash(id),
  baseDigest: hash('base'),
  headDigest: hash(id + 'head'),
  diffDigest: hash(id + 'diff'),
  repository: 'synthetic/synthetic-review-example',
  path: 'src/plain.tsx',
  headContent: 'export const x = 1;',
  expected: [],
}));
const corpus: LoadedEvaluationCorpus = {
  id: 'corpus',
  revision: 'v1',
  cases,
  provenance: {
    id: 'corpus',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: expected.length,
    })),
  },
};
const config: RecordedEvaluationConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'agent-a',
  agentVersion: 'v1',
  preset: 'basic',
  presetVersion: 'v1',
  model: 'model-a',
  modelVersion: 'v1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};
async function records(configuration: RecordedEvaluationConfiguration) {
  return Promise.all(
    cases.map(async (item) => {
      const result = await runMockReview({
        tenantId: '00000000-0000-4000-8000-000000000001',
        repository: item.repository,
        pullRequestNumber: 1,
        headSha: evaluationHeadSha(item.headDigest),
        files: [{ path: item.path, content: item.headContent }],
      });
      return {
        caseId: item.id,
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        corpusDigest: evaluationDocumentDigest(corpus.provenance),
        configurationDigest: evaluationDocumentDigest(configuration),
        result,
        publication: composeConsolidatedReview(result),
        elapsedMs: 3,
      };
    }),
  );
}

let baseline: Awaited<ReturnType<typeof records>>;
beforeAll(async () => {
  baseline = await records(config);
});

describe('recorded evaluation replay', () => {
  it('scores two versioned combinations in corpus order regardless of record order', () => {
    for (const configuration of [
      config,
      {
        ...config,
        agent: 'agent-b',
        agentVersion: 'v2',
        preset: 'full',
        presetVersion: 'v2',
        model: 'model-b',
        modelVersion: 'v2',
      },
    ]) {
      const input = baseline.map((record) => ({
        ...record,
        configurationDigest: evaluationDocumentDigest(configuration),
      }));
      const output = replayRecordedEvaluation(corpus, configuration, input);
      expect(output.results.map((r) => r.caseId)).toEqual(['a', 'b']);
      expect(output.outcome).toMatchObject({
        status: 'completed',
        metrics: { cleanCases: 2, falsePositives: 0 },
      });
      expect(replayRecordedEvaluation(corpus, configuration, input.toReversed())).toEqual(output);
    }
  });
  it('uses corpus labels separately and rejects an incomplete later record', () => {
    const input = baseline;
    const labeledCase = {
      ...cases[0]!,
      expected: [{ file: cases[0]!.path, severity: 'medium' as const, title: 'Expected issue' }],
    };
    const labeled = {
      ...corpus,
      cases: [labeledCase, cases[1]!],
      provenance: {
        ...corpus.provenance,
        cases: [
          { ...corpus.provenance.cases[0]!, expectedFindings: 1 },
          corpus.provenance.cases[1]!,
        ],
      },
    };
    const bound = input.map((record) => ({
      ...record,
      corpusDigest: evaluationDocumentDigest(labeled.provenance),
    }));
    expect(replayRecordedEvaluation(labeled, config, bound).outcome.metrics).toMatchObject({
      falseNegatives: 1,
      truePositives: 0,
    });
    const incomplete = {
      ...bound[1]!,
      result: {
        ...bound[1]!.result,
        workflowState: { ...bound[1]!.result.workflowState, state: 'failed' as const },
      },
    };
    expect(() => replayRecordedEvaluation(labeled, config, [bound[0]!, incomplete])).toThrow();
  });
  it('refuses missing, extra, duplicate, stale and mismatched bindings', () => {
    const input = baseline;
    for (const invalid of [
      [],
      [input[0]!],
      [input[0]!, input[0]!],
      [...input, input[0]!],
      [{ ...input[0]!, caseId: 'other' }, input[1]!],
      [{ ...input[0]!, caseDigest: hash('other') }, input[1]!],
      [{ ...input[0]!, headDigest: hash('stale') }, input[1]!],
      [{ ...input[0]!, corpusDigest: hash('other') }, input[1]!],
      [{ ...input[0]!, configurationDigest: hash('other') }, input[1]!],
      [{ ...input[0]!, result: { ...input[0]!.result, headSha: 'f'.repeat(40) } }, input[1]!],
    ]) {
      expect(() => replayRecordedEvaluation(corpus, config, invalid)).toThrow();
    }
    expect(() =>
      replayRecordedEvaluation({ ...corpus, revision: 'other' }, config, input),
    ).toThrow();
    expect(() =>
      replayRecordedEvaluation({ ...corpus, cases: [cases[0]!, cases[0]!] }, config, input),
    ).toThrow();
    expect(() =>
      replayRecordedEvaluation(corpus, { ...config, modelVersion: 'v2' }, input),
    ).toThrow();
  });
});
