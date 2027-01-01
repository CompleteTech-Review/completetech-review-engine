import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { inspectHelmJobIndexRuleCoverage } from '../src/helm-job-index-rule-coverage.js';

const chart = { name: 'shop', version: '1.0.0' };
const evaluate = (
  documents: Record<string, unknown>[],
  completeness: 'complete' | 'incomplete' = 'complete',
) => {
  const normalized: (Record<string, unknown> & { templatePath: string; documentIndex: number })[] =
    documents.map((document, index) => ({
      templatePath: `templates/job-${index}.yaml`,
      documentIndex: index,
      ...document,
    }));
  return inspectHelmJobIndexRuleCoverage({
    inventory: {
      chart,
      renderRevision: 'render-1',
      completeness,
      templates: normalized.map((doc, index) => ({
        path: doc.templatePath as string,
        documents: [
          {
            documentIndex: index,
            apiVersion: 'batch/v1',
            kind: typeof doc.kind === 'string' ? doc.kind : 'Job',
            name: `job-${index}`,
            ...(typeof doc.namespace === 'string' ? { namespace: doc.namespace } : {}),
          },
        ],
      })),
      validation: { chart, renderRevision: 'render-1', report: [] },
    },
    documents: normalized,
  });
};

describe('Helm Job index rule coverage', () => {
  it('returns the first feasible alternative and a compact deterministic witness', () => {
    const result = evaluate([
      {
        completionMode: 'Indexed',
        completions: 5,
        namespace: 'blue',
        requiredCompletionIndexes: '1-2',
        successPolicy: {
          rules: [
            { succeededIndexes: '0-2', succeededCount: 3 },
            { succeededIndexes: '0-4', succeededCount: 2 },
          ],
        },
      },
    ]);
    expect(result.findings).toEqual([
      {
        location: { templatePath: 'templates/job-0.yaml', documentIndex: 0 },
        namespace: 'blue',
        requiredIndex: 1,
        witness: { ruleIndex: 1, selectedIndexes: '0,2' },
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('handles below-range counts, overlapping ranges, and exact completion bounds', () => {
    const result = evaluate([
      {
        completionMode: 'Indexed',
        completions: 8,
        requiredCompletionIndexes: '4',
        successPolicy: { rules: [{ succeededIndexes: '0-5,3-7', succeededCount: 7 }] },
      },
      {
        completionMode: 'Indexed',
        completions: 8,
        requiredCompletionIndexes: '7',
        successPolicy: { rules: [{ succeededIndexes: '0-7', succeededCount: 8 }] },
      },
      {
        completionMode: 'Indexed',
        completions: 8,
        requiredCompletionIndexes: '7',
        successPolicy: { rules: [{ succeededIndexes: '0-8', succeededCount: 1 }] },
      },
    ]);
    expect(result.findings.map((item) => item.requiredIndex)).toEqual([4]);
    expect(result.unresolved).toEqual([]);
  });

  it('uses the changed completions bound, skips ordinary Jobs, and leaves partial renders unknown', () => {
    const changed = evaluate([
      {
        completionMode: 'Indexed',
        completions: 4,
        requiredCompletionIndexes: '3',
        successPolicy: { rules: [{ succeededCount: 3 }] },
      },
    ]);
    expect(changed.findings[0]?.witness).toEqual({ ruleIndex: 0, selectedIndexes: '0-2' });
    expect(
      evaluate([
        {
          completionMode: 'NonIndexed',
          completions: 4,
          requiredCompletionIndexes: '3',
          successPolicy: { rules: [{ succeededCount: 1 }] },
        },
      ]).findings,
    ).toEqual([]);
    expect(
      evaluate(
        [
          {
            completionMode: 'Indexed',
            completions: 4,
            requiredCompletionIndexes: '3',
            successPolicy: { rules: [{ succeededCount: 1 }] },
          },
        ],
        'incomplete',
      ).unresolved,
    ).toEqual([{ code: 'render-unavailable' }]);
  });

  it('keeps explicit all-index rules from claiming omitted required indexes', () => {
    const result = evaluate([
      {
        completionMode: 'Indexed',
        completions: 6,
        requiredCompletionIndexes: '2',
        successPolicy: { rules: [{ succeededIndexes: '0-2' }, { succeededIndexes: '2-5' }] },
      },
    ]);
    expect(result.findings).toEqual([]);
  });

  it('finds a required index in a gap between alternative all-index rules', () => {
    const result = evaluate([
      {
        completionMode: 'Indexed',
        completions: 6,
        requiredCompletionIndexes: '1-5',
        successPolicy: {
          rules: [{ succeededIndexes: '1-2' }, { succeededIndexes: '4-5' }],
        },
      },
    ]);
    expect(result.findings[0]).toMatchObject({
      requiredIndex: 3,
      witness: { ruleIndex: 0, selectedIndexes: '1-2' },
    });
  });

  it('represents very large feasible selections as ranges without expanding them', () => {
    const result = evaluate([
      {
        completionMode: 'Indexed',
        completions: 1_000_000_000,
        requiredCompletionIndexes: '999999999',
        successPolicy: { rules: [{ succeededCount: 999_999_999 }] },
      },
    ]);
    expect(result.findings[0]?.witness).toEqual({ ruleIndex: 0, selectedIndexes: '0-999999998' });
  });

  it('replays independent clean and defect labels by exact witness, keeping partial renders unscored', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/helm-job-index-rule-coverage-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        job: Record<string, unknown>;
        expected: {
          findings: {
            templatePath: string;
            documentIndex: number;
            namespace?: string;
            requiredIndex: number;
            ruleIndex: number;
            selectedIndexes: string;
          }[];
        };
        unscored: boolean;
      }[];
    };
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let unknown = 0;
    for (const entry of corpus.cases) {
      const result = evaluate(
        [{ ...entry.job, namespace: 'blue' }],
        entry.unscored ? 'incomplete' : 'complete',
      );
      if (entry.unscored) {
        unknown++;
        continue;
      }
      const normalize = (findings: typeof entry.expected.findings) =>
        findings.map((finding) => JSON.stringify(finding)).sort();
      const actual = normalize(
        result.findings.map((finding) => ({
          templatePath: finding.location.templatePath,
          documentIndex: finding.location.documentIndex,
          ...(finding.namespace ? { namespace: finding.namespace } : {}),
          requiredIndex: finding.requiredIndex,
          ruleIndex: finding.witness.ruleIndex,
          selectedIndexes: finding.witness.selectedIndexes,
        })),
      );
      const expected = normalize(entry.expected.findings);
      truePositives += actual.filter((label) => expected.includes(label)).length;
      falsePositives += actual.filter((label) => !expected.includes(label)).length;
      falseNegatives += expected.filter((label) => !actual.includes(label)).length;
    }
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      unknown,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
    }).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      unknown: 1,
      precision: 1,
      recall: 1,
    });
  });
});
