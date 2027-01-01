import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareLoopDataAccess } from '../src/loop-data-access-delta.js';
import { compareLoopQueryBatching } from '../src/loop-query-batching.js';

type Label = string;
type CorpusCase = {
  id: string;
  before: { complete: boolean; sites: never[] };
  after: { complete: boolean; sites: never[] };
  itemCount?: number | null;
  label: Label;
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/data-access-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; dataAccessCases: CorpusCase[]; queryBatchingCases: CorpusCase[] };

type Observation = { identity: string; label: Label };
function score(observed: Observation[], labeled: Observation[]) {
  const predicted = new Map(observed.map((item) => [item.identity, item.label]));
  const expected = new Map(labeled.map((item) => [item.identity, item.label]));
  const truePositives = [...predicted].filter(
    ([id, label]) => label !== 'unavailable' && label !== 'clean' && expected.get(id) === label,
  ).length;
  const predictedFindings = observed.filter(
    (item) => item.label !== 'clean' && item.label !== 'unavailable',
  ).length;
  const labeledFindings = labeled.filter(
    (item) => item.label !== 'clean' && item.label !== 'unavailable',
  ).length;
  const unavailableCases = labeled.filter((item) => item.label === 'unavailable').length;
  return {
    truePositives,
    predictedFindings,
    labeledFindings,
    precision: predictedFindings ? truePositives / predictedFindings : 0,
    recall: labeledFindings ? truePositives / labeledFindings : 0,
    unavailableCases,
  };
}

const dataAccessObserved = corpus.dataAccessCases.map((item) => {
  const result = compareLoopDataAccess({
    before: item.before as never,
    after: item.after as never,
  });
  const diagnostic = result.diagnostics[0];
  const label = result.status === 'inconclusive' ? 'unavailable' : (diagnostic?.code ?? 'clean');
  return { id: item.id, label, result };
});
const batchingObserved = corpus.queryBatchingCases.map((item) => {
  const result = compareLoopQueryBatching({
    before: item.before as never,
    after: item.after as never,
    itemCount: item.itemCount ?? null,
  });
  const diagnostic = result.diagnostics[0];
  const label = result.status === 'inconclusive' ? 'unavailable' : (diagnostic?.code ?? 'clean');
  return { id: item.id, label, result };
});

function observations(items: { id: string; label: string }[]): Observation[] {
  return items.map(({ id, label }) => ({ identity: id, label }));
}

describe('PerfLens data access corpus v1 replay', () => {
  it('covers each independently labeled case exactly and preserves model inferred evidence', () => {
    expect(corpus.version).toBe(1);
    expect(dataAccessObserved.map(({ id, label }) => ({ id, label }))).toEqual(
      corpus.dataAccessCases.map(({ id, label }) => ({ id, label })),
    );
    expect(batchingObserved.map(({ id, label }) => ({ id, label }))).toEqual(
      corpus.queryBatchingCases.map(({ id, label }) => ({ id, label })),
    );
    expect(
      dataAccessObserved.every(({ result }) => result.evidenceLevel === 'model_inferred'),
    ).toBe(true);
    expect(batchingObserved.every(({ result }) => result.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
    expect(
      dataAccessObserved.find(({ id }) => id === 'moved-stable-site')?.result.diagnostics,
    ).toEqual([]);
    expect(
      batchingObserved.find(({ id }) => id === 'batch-reduction-crosses-request-boundary')?.result,
    ).toMatchObject({
      diagnostics: [{ before: { calls: 2, batchSize: 6 }, after: { calls: 3, batchSize: 5 } }],
    });
  });

  it('scores each comparator separately by one-to-one case identity and rejects a wrong label', () => {
    const dataScore = score(observations(dataAccessObserved), observations(corpus.dataAccessCases));
    const batchingScore = score(
      observations(batchingObserved),
      observations(corpus.queryBatchingCases),
    );
    expect(dataScore).toEqual({
      truePositives: 3,
      predictedFindings: 3,
      labeledFindings: 3,
      precision: 1,
      recall: 1,
      unavailableCases: 1,
    });
    expect(batchingScore).toEqual({
      truePositives: 1,
      predictedFindings: 1,
      labeledFindings: 1,
      precision: 1,
      recall: 1,
      unavailableCases: 2,
    });

    const wrongLabel = corpus.dataAccessCases.map((item) =>
      item.id === 'new-repeated-query' ? { ...item, label: 'clean' } : item,
    );
    expect(score(observations(dataAccessObserved), observations(wrongLabel))).not.toEqual(
      dataScore,
    );
  });
});
