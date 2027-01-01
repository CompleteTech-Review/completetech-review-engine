import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinRowLinkRetargeting,
  GHERKIN_ROW_LINK_RETARGETING_VERSION,
  type GherkinRowLinkRevision,
} from '../src/gherkin-row-link-retargeting.js';
import {
  compareGherkinStepOutcomes,
  GHERKIN_STEP_OUTCOMES_VERSION,
  type GherkinStepOutcomesRevisionInput,
} from '../src/gherkin-step-outcomes.js';

type LinkLabel = { kind: string; identifier: string };
type OutcomeLabel = { scenarioId: string; kind: string; identifier: string };
type InconclusiveLabel = { stage: string; scenarioId: string; reason: string };
type CorpusCase = {
  id: string;
  description: string;
  input: {
    beforeRows: GherkinRowLinkRevision;
    afterRows: GherkinRowLinkRevision;
    correspondences: Parameters<typeof analyzeGherkinRowLinkRetargeting>[0]['correspondences'];
    beforeOutcomes: GherkinStepOutcomesRevisionInput;
    afterOutcomes: GherkinStepOutcomesRevisionInput;
  };
  expected: {
    retainedLinks: LinkLabel[];
    removedLinks: LinkLabel[];
    addedLinks: LinkLabel[];
    outcomeLosses: OutcomeLabel[];
    retainedOutcomes: OutcomeLabel[];
    ambiguousRows?: Array<{ side: string; rowLine: number }>;
    inconclusive: InconclusiveLabel[];
  };
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersions: Record<string, string>;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/outline-trace-outcome-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedCaseIds = [
  'linked-example-assertion-lost',
  'moved-row-assertion-retained',
  'retargeted-row-outcome-unchanged',
  'ambiguous-row-incomplete-parse',
];

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex(
      (candidate) => JSON.stringify(candidate) === JSON.stringify(item),
    );
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const pDenominator = truePositives + falsePositives;
  const rDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: pDenominator ? truePositives / pDenominator : null,
    recall: rDenominator ? truePositives / rDenominator : null,
  };
}

describe('outline trace and outcome corpus v1', () => {
  it('replays stable cases and scores link, assertion, and unknown dimensions independently', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('outline-trace-outcome-corpus-v1');
    expect(corpus.checkerVersions).toEqual({
      rowLinks: GHERKIN_ROW_LINK_RETARGETING_VERSION,
      stepOutcomes: GHERKIN_STEP_OUTCOMES_VERSION,
    });
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const entry of corpus.cases) {
      const links = analyzeGherkinRowLinkRetargeting({
        before: entry.input.beforeRows,
        after: entry.input.afterRows,
        correspondences: entry.input.correspondences,
      });
      const outcomes = compareGherkinStepOutcomes({
        previous: entry.input.beforeOutcomes,
        head: entry.input.afterOutcomes,
      });
      expect(
        links.comparisons.every((comparison) => comparison.evidenceLevel === 'model_inferred'),
      ).toBe(true);
      expect(outcomes.evidenceLevel).toBe('model_inferred');
      expect(outcomes.representsTestExecution).toBe(false);

      const linkLabels = (items: readonly { kind: string; identifier: string }[]) =>
        items.map(({ kind, identifier }) => ({ kind, identifier }));
      const observed = {
        retainedLinks: linkLabels(links.comparisons.flatMap(({ retained }) => retained)),
        removedLinks: linkLabels(links.removedTargets),
        addedLinks: linkLabels(links.addedTargets),
        outcomeLosses: outcomes.losses.map(({ scenarioId, kind, identifier }) => ({
          scenarioId,
          kind,
          identifier,
        })),
        retainedOutcomes: outcomes.retainedWithOutcome.map(({ scenarioId, kind, identifier }) => ({
          scenarioId,
          kind,
          identifier,
        })),
        ambiguousRows: links.ambiguousMappings.map(({ side, location }) => ({
          side,
          rowLine: location.rowLine,
        })),
        inconclusive: outcomes.inconclusive.map(({ stage, scenarioId, reason }) => ({
          stage,
          scenarioId,
          reason,
        })),
      };
      for (const [dimension, expected, actual] of [
        ['retainedLinks', entry.expected.retainedLinks, observed.retainedLinks],
        ['removedLinks', entry.expected.removedLinks, observed.removedLinks],
        ['addedLinks', entry.expected.addedLinks, observed.addedLinks],
        ['outcomeLosses', entry.expected.outcomeLosses, observed.outcomeLosses],
        ['retainedOutcomes', entry.expected.retainedOutcomes, observed.retainedOutcomes],
        ['inconclusive', entry.expected.inconclusive, observed.inconclusive],
      ] as const) {
        expect(score(expected, actual), `${entry.id}: ${dimension}`).toEqual({
          truePositives: expected.length,
          falsePositives: 0,
          falseNegatives: 0,
          precision: expected.length ? 1 : null,
          recall: expected.length ? 1 : null,
        });
      }
      expect(observed.ambiguousRows).toEqual(entry.expected.ambiguousRows ?? []);
    }
  });
});
