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
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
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
const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean',
    caseDigest: digest('case:clean'),
    baseDigest: digest('base:clean'),
    headDigest: digest('head:clean'),
    diffDigest: digest('diff:clean'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.tsx',
    headContent: 'export const value = 1;',
    expected: [],
  },
  {
    id: 'finding',
    caseDigest: digest('case:finding'),
    baseDigest: digest('base:finding'),
    headDigest: digest('head:finding'),
    diffDigest: digest('diff:finding'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/finding.tsx',
    headContent: 'eval(input);',
    expected: [],
  },
];
const corpus: LoadedEvaluationCorpus = {
  id: 'noise-audit',
  revision: 'v1',
  cases,
  provenance: {
    id: 'noise-audit',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: digest('manifest'),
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
const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const configurationDigest = evaluationDocumentDigest(configuration);

async function dryRun(
  item: LoadedEvaluationCase,
  content: string,
  maxInlineComments: number,
  duplicateFirstFinding = false,
): Promise<RecordedEvaluationOutput> {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content }],
    reviewEventPolicy: 'state_driven',
  });
  const policy = { ...base.policy, values: { ...base.policy.values, maxInlineComments } };
  const findings = base.findings.map((finding) => ({ ...finding, line: 1 }));
  if (duplicateFirstFinding && findings[0]) findings.push({ ...findings[0] });
  const result = { ...base, policy, findings };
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
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${lines.length} @@\n+${content.replaceAll('\n', '\n+')}${content.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`,
    },
    ranges: result.findings.map((_, findingIndex) => ({ findingIndex, side: 'RIGHT' as const })),
  };
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest,
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs: 1,
  };
}

describe('recorded inline noise budget audit', () => {
  it('reports zero budget, no findings, inline capacity, and mixed case totals', async () => {
    const clean = await dryRun(cases[0]!, 'export const ok = 1;', 1);
    const zeroBudget = await dryRun(cases[1]!, 'eval(input);', 0);
    const report = auditRecordedInlineNoiseBudget(corpus, configuration, [zeroBudget, clean]);
    expect(report.cases).toEqual([
      expect.objectContaining({
        caseId: 'clean',
        status: 'no_findings',
        evaluatedOccurrences: 0,
        capReached: false,
      }),
      expect.objectContaining({
        caseId: 'finding',
        status: 'zero_budget',
        inlineComments: 0,
        capReached: true,
      }),
    ]);
    expect(report.totals.evaluatedOccurrences).toBe(
      report.totals.inlineComments + report.totals.summaryOnlyOccurrences,
    );
    expect(report.totals.evaluatedOccurrences).toBeGreaterThan(0);
  });

  it('counts occurrences and preserves corpus order when recordings are reordered', async () => {
    const records = await Promise.all([
      dryRun(cases[0]!, 'eval(input);', 2),
      dryRun(cases[1]!, 'eval(input);', 1),
    ]);
    const first = auditRecordedInlineNoiseBudget(corpus, configuration, records);
    const reordered = auditRecordedInlineNoiseBudget(corpus, configuration, records.toReversed());
    expect(reordered).toEqual(first);
    expect(first.cases.map(({ caseId }) => caseId)).toEqual(['clean', 'finding']);
    expect(first.cases[0]!.inlineComments).toBeGreaterThan(0);
    expect(first.cases[0]!.capReached).toBe(false);
    expect(first.cases[1]!.capReached).toBe(true);
  });

  it('counts repeated finding IDs as occurrences and reports a cap below capacity', async () => {
    const records = [
      await dryRun(cases[0]!, 'export const ok = 1;', 2),
      await dryRun(cases[1]!, 'eval(input);', 1, true),
    ];
    const report = auditRecordedInlineNoiseBudget(corpus, configuration, records);
    expect(report.cases[1]).toMatchObject({
      evaluatedOccurrences: 2,
      inlineComments: 1,
      summaryOnlyOccurrences: 1,
      configuredCap: 1,
      capReached: true,
    });
  });

  it('returns no partial report when a later publication partition is invalid', async () => {
    const valid = await dryRun(cases[0]!, 'eval(input);', 1);
    const invalid = await dryRun(cases[1]!, 'eval(input);', 1);
    const broken = {
      ...invalid,
      publication: {
        ...invalid.publication,
        noiseBudget: { ...invalid.publication.noiseBudget, summaryFindingIds: ['missing'] },
      },
    };
    expect(() => auditRecordedInlineNoiseBudget(corpus, configuration, [valid, broken])).toThrow(
      'Recorded evaluation invalid input',
    );
  });
});
