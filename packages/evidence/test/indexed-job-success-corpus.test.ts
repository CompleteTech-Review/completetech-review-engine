import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectHelmJobSuccessPolicyFit } from '../src/helm-job-success-policy-fit.js';

interface IssueLabel {
  templatePath: string;
  documentIndex: number;
  ruleIndex: number;
  code: string;
}
interface OverallLabel {
  templatePath: string;
  documentIndex: number;
  status: string;
}
interface CorpusCase {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: Parameters<typeof inspectHelmJobSuccessPolicyFit>[0]['inventory']['templates'];
  documents: Parameters<typeof inspectHelmJobSuccessPolicyFit>[0]['documents'];
  expectedIssues: IssueLabel[];
  expectedOverall: OverallLabel[];
  inconclusive?: string;
}

const corpusPath = resolve('../../fixtures/evaluation/indexed-job-success-corpus-v1/corpus.json');
const expectedIds = [
  'overlapping-ranges-count-exceeds-union',
  'index-outside-completions',
  'feasible-alternative-keeps-job-viable',
  'sparse-valid-selection',
  'count-equals-completions',
  'malformed-rule-is-inconclusive',
  'failed-render-unavailable',
];
const identity = (label: IssueLabel | OverallLabel) => JSON.stringify(label);

function score(expected: IssueLabel[], actual: IssueLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => identity(label) === identity(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  return { truePositives, falsePositives, misses: unmatched.length };
}

describe('Indexed Job success policy corpus', () => {
  it('replays the exact versioned cases and scores independently authored rule labels', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const expected: IssueLabel[] = [];
    const actual: IssueLabel[] = [];
    let inconclusiveCases = 0;
    for (const item of corpus.cases) {
      const chart = { name: 'success-corpus', version: '1.0.0' };
      const result = inspectHelmJobSuccessPolicyFit({
        inventory: {
          chart,
          renderRevision: 'corpus-v1',
          completeness: item.completeness,
          templates: item.templates,
          validation: { chart, renderRevision: 'corpus-v1', report: [] },
        },
        documents: item.documents,
      });

      if (item.inconclusive) {
        inconclusiveCases += 1;
        if (item.inconclusive === 'failed-render') {
          expect(result.ruleIssues, item.id).toEqual([]);
          expect(result.overall, item.id).toEqual([]);
          expect(result.unresolved, item.id).toEqual([{ code: 'render-unavailable' }]);
        } else {
          expect(result.unresolved, item.id).toEqual([
            {
              code: 'unsupported-index-set',
              location: { templatePath: 'templates/malformed.yaml', documentIndex: 0 },
              ruleIndex: 0,
            },
          ]);
          expect(result.overall, item.id).toEqual([
            {
              location: { templatePath: 'templates/malformed.yaml', documentIndex: 0 },
              status: 'unknown',
            },
          ]);
        }
        continue;
      }

      const expectedOverall = item.expectedOverall.map(
        ({ templatePath, documentIndex, status }) => ({
          location: { templatePath, documentIndex },
          status,
        }),
      );
      expect(result.overall, item.id).toEqual(expectedOverall);
      const expectedAssessments = item.expectedOverall.flatMap(
        ({ templatePath, documentIndex }) => {
          const document = item.documents.find(
            (candidate) =>
              candidate.templatePath === templatePath && candidate.documentIndex === documentIndex,
          );
          const statusByRule = new Map(
            item.expectedIssues
              .filter(
                (label) =>
                  label.templatePath === templatePath && label.documentIndex === documentIndex,
              )
              .map((label) => [label.ruleIndex, label.code]),
          );
          return (document?.successPolicy as { rules: unknown[] }).rules.map((_, ruleIndex) => ({
            location: { templatePath, documentIndex },
            ruleIndex,
            status: statusByRule.has(ruleIndex) ? 'infeasible' : 'feasible',
          }));
        },
      );
      expect(result.ruleAssessments, item.id).toEqual(expectedAssessments);

      expected.push(...item.expectedIssues);
      actual.push(
        ...result.ruleIssues.map((issue) => ({
          templatePath: issue.location.templatePath,
          documentIndex: issue.location.documentIndex,
          ruleIndex: issue.ruleIndex,
          code: issue.code,
        })),
      );
    }

    expect(inconclusiveCases).toBe(2);
    expect(score(expected, actual)).toEqual({ truePositives: 3, falsePositives: 0, misses: 0 });
  });

  it('matches rule observations one to one and rejects a wrong label', () => {
    const expected: IssueLabel[] = [
      {
        templatePath: 'templates/job.yaml',
        documentIndex: 2,
        ruleIndex: 1,
        code: 'index-outside-completions',
      },
    ];
    expect(score(expected, [{ ...expected[0]!, code: 'succeeded-count-unattainable' }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
    });
    expect(score([...expected, ...expected], [expected[0]!])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
    });
    expect(score(expected, [...expected, ...expected])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
