import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { DiffPositionContext } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { auditRecordedInlineNoiseBudget } from '../src/recorded-noise-budget-audit.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from '../src/recorded-replay.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const configuration: Configuration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synthetic',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};
const tenantId = '10000000-0000-4000-8000-000000000001';
const cases: LoadedEvaluationCase[] = ['first', 'second'].map((id) => ({
  id,
  caseDigest: hash(`case:${id}`),
  baseDigest: hash(`base:${id}`),
  headDigest: hash(`head:${id}`),
  diffDigest: hash(`diff:${id}`),
  repository: 'synthetic/synthetic-review-example',
  path: `src/${id}.ts`,
  headContent: 'eval(input);',
  expected: [],
}));
const corpus: LoadedEvaluationCorpus = {
  id: 'cap-consistency',
  revision: 'v1',
  cases,
  provenance: {
    id: 'cap-consistency',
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

async function recording(
  item: LoadedEvaluationCase,
  cap: number,
): Promise<RecordedEvaluationOutput> {
  const content = 'eval(input);';
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content }],
    reviewEventPolicy: 'state_driven',
  });
  const result = {
    ...base,
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: cap } },
    findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
  };
  const lines = content.split('\n');
  const context: DiffPositionContext = {
    snapshot: {
      owner: 'synthetic',
      repo: 'synthetic-review-example',
      pullNumber: 1,
      headSha: result.headSha,
      files: [
        {
          filename: item.path,
          status: 'added',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(content)}\0`)
            .update(content)
            .digest('hex'),
          additions: lines.length,
          deletions: 0,
          changes: lines.length,
          content,
        },
      ],
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,1 @@\n+${content}\n\\ No newline at end of file\n`,
    },
    ranges: result.findings.map((_, findingIndex) => ({ findingIndex, side: 'RIGHT' as const })),
  };
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs: 1,
  };
}

describe('recorded cap source consistency', () => {
  it('uses the same stable records for replay and audit even when array map substitutes a cap', async () => {
    const original = await Promise.all(cases.map((item) => recording(item, 2)));
    const ordinary = replayRecordedEvaluation(corpus, configuration, original);
    const changedCap = {
      ...original[0]!,
      publication: {
        ...original[0]!.publication,
        noiseBudget: { ...original[0]!.publication.noiseBudget, maxInlineComments: 99 },
      },
    };
    const adversarial = [...original] as RecordedEvaluationOutput[];
    Object.setPrototypeOf(adversarial, {
      map: () => [changedCap, original[1]!],
    });

    const report = auditRecordedInlineNoiseBudget(corpus, configuration, adversarial);
    expect(
      report.cases.map(({ configuredCap, inlineComments, capReached }) => ({
        configuredCap,
        inlineComments,
        capReached,
      })),
    ).toEqual(
      ordinary.results.map((result, index) => ({
        configuredCap: original[index]!.publication.noiseBudget.maxInlineComments,
        inlineComments: result.inlineComments,
        capReached:
          result.actualFindings > 0 &&
          result.inlineComments >= original[index]!.publication.noiseBudget.maxInlineComments,
      })),
    );
    expect(report.totals.inlineComments).toBe(
      ordinary.results.reduce((sum, result) => sum + result.inlineComments, 0),
    );
    expect(report.cases.map(({ caseId }) => caseId)).toEqual(['first', 'second']);
  });

  it('rejects duplicate case IDs without returning partial metrics', async () => {
    const first = await recording(cases[0]!, 0);
    const second = await recording(cases[1]!, 1);
    expect(() =>
      auditRecordedInlineNoiseBudget(corpus, configuration, [
        first,
        { ...second, caseId: first.caseId },
      ]),
    ).toThrow('Recorded evaluation invalid input');
  });

  it('retains valid zero and nonzero budget results when recording order is reversed', async () => {
    const zero = await recording(cases[0]!, 0);
    const nonzero = await recording(cases[1]!, 3);
    const report = auditRecordedInlineNoiseBudget(corpus, configuration, [nonzero, zero]);
    expect(
      report.cases.map(({ caseId, configuredCap, status }) => ({ caseId, configuredCap, status })),
    ).toEqual([
      { caseId: 'first', configuredCap: 0, status: 'zero_budget' },
      { caseId: 'second', configuredCap: 3, status: 'findings' },
    ]);
  });
});
