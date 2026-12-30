import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyTransitionLoss,
  type JourneyFlowGraph,
  type JourneyTransitionLossDiagnostic,
} from '../src/journey-transition-loss.js';

type Label = Exclude<JourneyTransitionLossDiagnostic, { code: 'inconclusive' }>;
type ExpectedLabel = {
  [Code in Label['code']]: Omit<Extract<Label, { code: Code }>, 'evidenceLevel'>;
}[Label['code']];
type Case = {
  id: string;
  beforeRevisionId: string;
  afterRevisionId: string;
  reverseEdges?: boolean;
  beforeComplete?: boolean;
  expected: ExpectedLabel[] | null;
};
type Corpus = {
  version: number;
  revisions: Record<string, JourneyFlowGraph>;
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/journey-action-destination-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-to-corrected',
  'permuted-seeded-to-corrected',
  'corrected-to-independent-clean-control',
  'incomplete-revision-unscored',
];

function identity(item: ExpectedLabel | Label): string {
  switch (item.code) {
    case 'removed-transition':
    case 'removed-alternative':
      return JSON.stringify([
        item.code,
        item.flowId,
        item.sourceState,
        item.action,
        item.destinationState,
      ]);
    case 'changed-destination':
      return JSON.stringify([
        item.code,
        item.flowId,
        item.sourceState,
        item.action,
        item.beforeDestination,
        item.afterDestination,
      ]);
  }
}

function score(actual: readonly Label[], expected: readonly ExpectedLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay(corpus: Corpus, item: Case) {
  const before = corpus.revisions[item.beforeRevisionId];
  const after = corpus.revisions[item.afterRevisionId];
  expect(before, `${item.id}: known before revision`).toBeDefined();
  expect(after, `${item.id}: known after revision`).toBeDefined();
  const beforeGraph = {
    ...before!,
    complete: item.beforeComplete ?? before!.complete,
    edges: item.reverseEdges ? [...before!.edges].reverse() : before!.edges,
  };
  const afterGraph = {
    ...after!,
    edges: item.reverseEdges ? [...after!.edges].reverse() : after!.edges,
  };
  return compareJourneyTransitionLoss({ before: beforeGraph, after: afterGraph });
}

describe('JourneyWise action and destination corpus v1', () => {
  it('replays independently labeled seeded, corrected, clean, and permuted revisions', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(Object.keys(corpus.revisions).sort()).toEqual([
      'clean-journey-003',
      'corrected-journey-002',
      'seeded-journey-001',
    ]);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    let actualTotal: Label[] = [];
    let expectedTotal: ExpectedLabel[] = [];
    let unscored = 0;
    for (const item of corpus.cases) {
      const result = replay(corpus, item);
      if (item.expected === null) {
        unscored++;
        expect(result.status, `${item.id}: incomplete graphs`).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        continue;
      }
      expect(result.status, `${item.id}: complete graphs`).toBe('complete');
      const actual = result.diagnostics.filter(
        (diagnostic): diagnostic is Label => diagnostic.code !== 'inconclusive',
      );
      const caseScore = score(actual, item.expected);
      expect(caseScore.falsePositives, `${item.id}: unexpected observations`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing labels`).toBe(0);
      actualTotal = [...actualTotal, ...actual];
      expectedTotal = [...expectedTotal, ...item.expected];
    }

    expect(unscored).toBe(1);
    expect(score(actualTotal, expectedTotal)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a perturbed independent label as one false positive and one miss', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    const item = corpus.cases.find(({ id }) => id === 'seeded-to-corrected');
    expect(item?.expected).not.toBeNull();
    expect(item?.expected).toHaveLength(3);
    const actual = replay(corpus, item!).diagnostics.filter(
      (diagnostic): diagnostic is Label => diagnostic.code !== 'inconclusive',
    );
    const altered = item!.expected!.map((label, index) =>
      index === 0 ? { ...label, destinationState: 'unrelated-destination' } : label,
    );
    expect(score(actual, altered)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
