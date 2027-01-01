import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReadinessCorpus } from '../src/readiness-corpus.js';
import { runReadinessEvaluation } from '../src/readiness-runtime.js';

const path = fileURLToPath(
  new URL('../../../fixtures/evaluation/readiness-inferred-blocker-v1.json', import.meta.url),
);

async function fixture() {
  return parseReadinessCorpus(JSON.parse(await readFile(path, 'utf8')));
}

describe('inferred blocker readiness corpus', () => {
  it('replays all five classes against literal expectations with no writes or model quality claim', async () => {
    const corpus = await fixture();
    const report = await runReadinessEvaluation(corpus);

    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'passed',
      matchedCases: 7,
      totalCases: 7,
    });
    expect(new Set(report.cases.map((entry) => entry.class))).toEqual(
      new Set(['pass', 'advisory', 'block', 'inconclusive', 'fail_closed']),
    );
    expect(report.publication).toEqual({ dryRun: true, actualWrites: 0, approvePlans: 0 });
    expect(report.modelQuality).toEqual({ status: 'not_measured', precision: null, recall: null });

    for (const [inferredId, staticId] of [
      ['inferred-comment-preview', 'static-comment-preview'],
      ['inferred-state-driven-preview', 'static-state-driven-preview'],
    ]) {
      const inferred = report.cases.find((entry) => entry.caseId === inferredId)!;
      const staticBlocker = report.cases.find((entry) => entry.caseId === staticId)!;
      expect(inferred.actual.blocking).toBe(false);
      expect(staticBlocker.actual.blocking).toBe(true);
      expect(inferred.actual.reviewEvent).toBe('COMMENT');
      expect(staticBlocker.actual.reviewEvent).toBe(
        staticId === 'static-comment-preview' ? 'COMMENT' : 'REQUEST_CHANGES',
      );
    }

    const weakEvidence = report.cases.find(
      (entry) => entry.caseId === 'inferred-dispute-keeps-incomplete-work',
    )!;
    expect(weakEvidence.actual.workflowState).toBe('incomplete');
    expect(weakEvidence.reasons).toContain('required specialist synthetic-required is missing');
    expect(weakEvidence.reasons).not.toContain('explicit consensus was inconclusive');
  });

  it('fails the strict gate when one hand-authored expectation is wrong', async () => {
    const corpus = await fixture();
    const first = corpus.cases[0]!;
    const altered = {
      ...corpus,
      cases: [
        { ...first, expected: { ...first.expected, blocking: true } },
        ...corpus.cases.slice(1),
      ],
    };
    const report = await runReadinessEvaluation(altered);

    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'failed',
      matchedCases: 6,
      totalCases: 7,
    });
    expect(report.cases[0]?.mismatches).toEqual(['blocking']);
  });
});
