import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  detectAriaLabelOrderChanges,
  type AriaLabelOrderInput,
  type AriaLabelOrderResult,
  type AriaLabelOrderUnpairedSource,
} from '../src/aria-label-order-change.js';

interface CorpusCase {
  id: string;
  input: AriaLabelOrderInput;
  expectedResults: AriaLabelOrderResult[];
  expectedUnpairedSources: AriaLabelOrderUnpairedSource[];
}

type Witness = { caseId: string; result: AriaLabelOrderResult };

const corpusFile = new URL(
  '../../../fixtures/evaluation/aria-label-sequence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusFile, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function score(observations: readonly Witness[], labels: readonly Witness[]) {
  const unmatched = [...labels];
  for (const observation of observations) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) unmatched.splice(index, 1);
  }
  const truePositives = labels.length - unmatched.length;
  return {
    truePositives,
    extras: observations.length - truePositives,
    misses: unmatched.length,
    precision: observations.length ? truePositives / observations.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('AccessFirst aria-labelledby sequence corpus v1', () => {
  const replays = corpus.cases.map((item) => ({
    ...item,
    report: detectAriaLabelOrderChanges(item.input),
  }));
  const observations = replays.flatMap(({ id, report }) =>
    report.reordered.map((result) => ({ caseId: id, result })),
  );
  const labels = corpus.cases.flatMap(({ id, expectedResults }) =>
    expectedResults
      .filter(({ status }) => status === 'reordered')
      .map((result) => ({ caseId: id, result })),
  );

  it('includes each v1 case exactly once', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'opposite-scoped-swaps',
      'replaced-source',
      'target-addition-and-removal',
      'three-label-rotation',
      'unresolved-ownership',
      'whitespace-only',
    ]);
  });

  it.each(replays)('checks both endpoints and the classification for $id', (item) => {
    const { report, expectedResults, expectedUnpairedSources } = item;
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.results).toStrictEqual(expectedResults);
    expect(report.indeterminate).toStrictEqual(
      expectedResults.filter(({ status }) => status === 'indeterminate'),
    );
    expect(report.unpairedSources).toStrictEqual(expectedUnpairedSources);
  });

  it('scores only pure reorders, matching entire witnesses one to one', () => {
    const measured = score(observations, labels);
    const retained = replays.flatMap(({ report }) => report.results);
    const indeterminate = replays.flatMap(({ report }) => report.indeterminate);
    const unpaired = replays.flatMap(({ report }) => report.unpairedSources);
    console.info('ARIA label sequence corpus v1', {
      retained: retained.length,
      indeterminate: indeterminate.length,
      unpaired: unpaired.length,
      ...measured,
    });
    expect(retained).toHaveLength(10);
    expect(indeterminate).toHaveLength(3);
    expect(unpaired).toHaveLength(2);
    expect(measured).toEqual({ truePositives: 3, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it.each([
    { field: 'token order', edit: { tokens: ['period', 'amount', 'currency'] } },
    { field: 'column', edit: { location: { path: 'src/price.tsx', line: 17, column: 5 } } },
  ])('counts a mislabelled $field as an extra and a miss', ({ edit }) => {
    const mislabelled = labels.map((label) => {
      if (label.caseId !== 'three-label-rotation') return label;
      const { result } = label;
      return { ...label, result: { ...result, after: { ...result.after, ...edit } } };
    });
    expect(score(observations, mislabelled)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('cannot credit a second copy of an observed swap against the same label', () => {
    const swaps = observations.filter(({ caseId }) => caseId === 'opposite-scoped-swaps');
    expect(swaps).toHaveLength(2);
    expect(score([...observations, swaps[0]!], labels)).toEqual({
      truePositives: 3,
      extras: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });
});
