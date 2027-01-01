import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareGherkinOutlineStepCoverage,
  GHERKIN_OUTLINE_STEP_COVERAGE_VERSION,
  type GherkinOutlineCoverageRevisionInput,
  type GherkinOutlineStepCoverageComparison,
} from '../src/gherkin-outline-step-coverage.js';

type Labels = Pick<
  GherkinOutlineStepCoverageComparison,
  'losses' | 'retainedWithAction' | 'inconclusive'
>;
type CorpusCase = {
  id: string;
  input: Parameters<typeof compareGherkinOutlineStepCoverage>[0];
  expected: Labels;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/outline-action-retention-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

function stepInventory(revision: GherkinOutlineCoverageRevisionInput) {
  return revision.scenarios
    .flatMap(({ steps }) =>
      steps.map(({ keyword, resolvedKeyword }) => `${keyword}/${resolvedKeyword}`),
    )
    .sort();
}

function stepCounts(revision: GherkinOutlineCoverageRevisionInput) {
  return Object.fromEntries(revision.scenarios.map(({ id, steps }) => [id, steps.length]));
}

function collect(read: (entry: CorpusCase) => Labels) {
  const cases = corpus.cases.map((entry) => ({ caseId: entry.id, labels: read(entry) }));
  const losses = cases.flatMap(({ caseId, labels }) =>
    labels.losses.map((loss) => ({ caseId, loss })),
  );
  const retained = cases.flatMap(({ caseId, labels }) =>
    labels.retainedWithAction.map((action) => ({ caseId, action })),
  );
  const inconclusive = cases.flatMap(({ caseId, labels }) =>
    labels.inconclusive.map((diagnostic) => ({ caseId, diagnostic })),
  );
  return { losses, retained, determinate: [...losses, ...retained], inconclusive };
}

function scoreOneToOne(expected: readonly object[], actual: readonly object[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const match = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (match === -1) continue;
    remaining.splice(match, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('SpecTrace outline action retention corpus v1', () => {
  it('pins the checker and the complete set of paired edits', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'outline-action-retention-corpus-v1',
      agentId: 'spectrace',
      checkerVersion: GHERKIN_OUTLINE_STEP_COVERAGE_VERSION,
    });
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'ambiguous-target',
      'cross-repository-loss',
      'resolved-and-survives',
      'shared-issue-line-swap',
      'unknown-dialect',
    ]);
  });

  it.each(corpus.cases)(
    '$id redistributes steps between two outlines with the same title',
    ({ input, expected }) => {
      const { previous, head } = input;
      const ids = previous.scenarios.map(({ id }) => id).sort();
      const names = [...previous.scenarios, ...head.scenarios].map(({ name }) => name);
      expect(ids).toHaveLength(2);
      expect(head.scenarios.map(({ id }) => id).sort()).toEqual(ids);
      expect(new Set(names).size).toBe(1);
      expect(stepInventory(head)).toEqual(stepInventory(previous));
      expect(stepCounts(head)).not.toEqual(stepCounts(previous));

      // Each outline in v1 has exactly one labelled outcome, including uncertain siblings.
      expect(
        [...expected.losses, ...expected.retainedWithAction, ...expected.inconclusive]
          .map(({ scenarioId }) => scenarioId)
          .sort(),
      ).toEqual(ids);
      if (expected.inconclusive.length) {
        expect(expected.retainedWithAction).toHaveLength(1);
      }
    },
  );

  it('keeps the same refund step counts when the counter retains only an And action', () => {
    const loss = corpus.cases.find(({ id }) => id === 'cross-repository-loss')!.input;
    const clean = corpus.cases.find(({ id }) => id === 'resolved-and-survives')!.input;
    expect(clean.previous).toEqual(loss.previous);
    expect(stepCounts(clean.head)).toEqual(stepCounts(loss.head));
    const counter = clean.head.scenarios.find(({ id }) => id === 'refund:counter');
    expect(counter?.steps).toMatchObject([
      { keyword: 'and', resolvedKeyword: 'when' },
      { keyword: 'then', resolvedKeyword: 'then' },
    ]);
  });

  it('scores complete scenario and target records with inconclusive outlines kept separate', () => {
    const expected = collect((entry) => entry.expected);
    const actual = collect(({ input }) => {
      const result = compareGherkinOutlineStepCoverage(input);
      expect(result).toMatchObject({
        version: corpus.checkerVersion,
        evidenceLevel: 'model_inferred',
        representsTestExecution: false,
      });
      return result;
    });

    for (const [group, count] of [
      ['losses', 2],
      ['retained', 6],
      ['determinate', 8],
    ] as const) {
      const score = scoreOneToOne(expected[group], actual[group]);
      console.info(group, score);
      expect(score, group).toEqual({
        truePositives: count,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
    }
    const reasons = actual.inconclusive.map(({ diagnostic }) => diagnostic.reason).sort();
    console.info('inconclusive', reasons);
    expect(reasons).toEqual(['ambiguous_link', 'unknown_dialect']);
    expect(scoreOneToOne(expected.inconclusive, actual.inconclusive)).toMatchObject({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it('counts a mislabelled witness as one extra and one miss even when totals agree', () => {
    const actual = collect(({ input }) => compareGherkinOutlineStepCoverage(input));
    for (const wrong of [
      { scenarioId: 'refund:online' },
      { kind: 'project_requirement' },
      { identifier: 'grove/online#17' },
      { source: 'project-field' },
    ] as const) {
      const mislabelled = collect(({ id, expected }) =>
        id === 'cross-repository-loss'
          ? { ...expected, losses: expected.losses.map((loss) => ({ ...loss, ...wrong })) }
          : expected,
      );
      expect(scoreOneToOne(mislabelled.losses, actual.losses)).toEqual({
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.5,
        recall: 0.5,
      });
      expect(scoreOneToOne(mislabelled.determinate, actual.determinate)).toEqual({
        truePositives: 7,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 7 / 8,
        recall: 7 / 8,
      });
    }
  });

  it('consumes a matching loss label only once', () => {
    const entry = corpus.cases.find(({ id }) => id === 'shared-issue-line-swap')!;
    const { losses } = compareGherkinOutlineStepCoverage(entry.input);
    expect(scoreOneToOne(entry.expected.losses, [...losses, ...losses])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
