import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareLoopQueryFanout } from '../src/loop-query-fanout.js';
import { compareLoopQueryRowLimits } from '../src/loop-query-row-limits.js';

type Observation = {
  caller: string;
  site: string;
  name: string;
  file: string;
  line: number;
  multiplicity: 'unknown' | 'single' | 'repeated';
  loopBounds: (number | null)[];
  callsPerIteration: 1 | 'unknown';
  limit: { kind: 'finite'; maxRows: number } | { kind: 'unbounded' } | { kind: 'unknown' };
};
type Label = 'regression' | 'clean' | 'unavailable';
type Expected = { caller: string; site: string; fanout: Label; rowLimit: Label };
type Corpus = {
  cases: { id: string; before: Observation[]; after: Observation[]; expected: Expected[] }[];
  expectedScores: {
    fanout: Score;
    rowLimit: Score;
  };
};
type Score = {
  truePositives: number;
  predictedRegressions: number;
  labeledRegressions: number;
  precision: number;
  recall: number;
};

const corpus = JSON.parse(
  readFileSync(
    new URL('./fixtures/evaluation/query-fanout-work-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;
const key = ({ caller, site }: Pick<Expected, 'caller' | 'site'>) =>
  `${caller.length}:${caller}${site}`;

function replay() {
  const observed: { fanout: Map<string, Label>; rowLimit: Map<string, Label> } = {
    fanout: new Map(),
    rowLimit: new Map(),
  };
  const unavailable: { fanout: Set<string>; rowLimit: Set<string> } = {
    fanout: new Set(),
    rowLimit: new Set(),
  };

  for (const item of corpus.cases) {
    const beforeFanout = item.before.map(
      ({ caller, site, name, file, line, multiplicity, loopBounds, callsPerIteration }) => ({
        functionIdentity: caller,
        siteIdentity: site,
        functionName: name,
        file,
        line,
        multiplicity,
        loopBounds,
        callsPerIteration,
      }),
    );
    const afterFanout = item.after.map(
      ({ caller, site, name, file, line, multiplicity, loopBounds, callsPerIteration }) => ({
        functionIdentity: caller,
        siteIdentity: site,
        functionName: name,
        file,
        line,
        multiplicity,
        loopBounds,
        callsPerIteration,
      }),
    );
    const toRowSite = ({ caller, site, name, file, line, multiplicity, limit }: Observation) => ({
      functionIdentity: caller,
      siteIdentity: site,
      functionName: name,
      file,
      line,
      multiplicity,
      effectiveLimit: limit,
    });
    const fanout = compareLoopQueryFanout({
      before: { complete: true, sites: beforeFanout },
      after: { complete: true, sites: afterFanout },
    });
    const rowLimit = compareLoopQueryRowLimits({
      before: { complete: true, sites: item.before.map(toRowSite) },
      after: { complete: true, sites: item.after.map(toRowSite) },
    });
    for (const expected of item.expected) {
      const id = key(expected);
      if (fanout.status === 'inconclusive') unavailable.fanout.add(id);
      else
        observed.fanout.set(
          id,
          fanout.diagnostics.some(
            (diagnostic) =>
              diagnostic.code === 'upper-bound-increased' &&
              diagnostic.functionIdentity === expected.caller &&
              diagnostic.siteIdentity === expected.site,
          )
            ? 'regression'
            : 'clean',
        );
      if (rowLimit.status === 'inconclusive') unavailable.rowLimit.add(id);
      else
        observed.rowLimit.set(
          id,
          rowLimit.diagnostics.some(
            (diagnostic) =>
              diagnostic.code !== 'inconclusive' &&
              diagnostic.functionIdentity === expected.caller &&
              diagnostic.siteIdentity === expected.site,
          )
            ? 'regression'
            : 'clean',
        );
    }
  }
  return { observed, unavailable };
}

function score(metric: 'fanout' | 'rowLimit', labels: Expected[], observed: Map<string, Label>) {
  const predicted = new Set(
    [...observed].filter(([, value]) => value === 'regression').map(([identity]) => identity),
  );
  const labeled = new Set(
    labels.filter((item) => item[metric] === 'regression').map((item) => key(item)),
  );
  const truePositives = [...predicted].filter((identity) => labeled.has(identity)).length;
  return {
    truePositives,
    predictedRegressions: predicted.size,
    labeledRegressions: labeled.size,
    precision: predicted.size ? truePositives / predicted.size : 0,
    recall: labeled.size ? truePositives / labeled.size : 0,
  };
}

describe('query fanout work corpus v1 replay', () => {
  it('matches hand-authored paired labels by caller and site, with unavailable evidence separate', () => {
    const { observed, unavailable } = replay();
    const labels = corpus.cases.flatMap((item) => item.expected);
    for (const metric of ['fanout', 'rowLimit'] as const) {
      const measured = labels.filter((item) => item[metric] !== 'unavailable');
      expect([...observed[metric].keys()].sort()).toEqual(measured.map(key).sort());
      expect([...unavailable[metric]].sort()).toEqual(
        labels
          .filter((item) => item[metric] === 'unavailable')
          .map(key)
          .sort(),
      );
      for (const item of measured) expect(observed[metric].get(key(item))).toBe(item[metric]);
      expect(score(metric, measured, observed[metric])).toEqual(corpus.expectedScores[metric]);
    }
    expect(unavailable.fanout.size).toBe(1);
    expect(unavailable.rowLimit.size).toBe(0);
  });

  it('makes a perturbed clean label create an extra result and a missed regression', () => {
    const { observed } = replay();
    const labels = corpus.cases.flatMap((item) => item.expected);
    const perturbed = labels.map((item) => {
      if (item.caller === 'caller-orders') return { ...item, fanout: 'clean' as const };
      if (item.caller === 'caller-empty') return { ...item, fanout: 'regression' as const };
      return item;
    });
    const changedScore = score(
      'fanout',
      perturbed.filter((item) => item.fanout !== 'unavailable'),
      observed.fanout,
    );
    expect(changedScore).toEqual({
      truePositives: 1,
      predictedRegressions: 2,
      labeledRegressions: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('keeps both comparators at the model-inferred evidence ceiling', () => {
    for (const item of corpus.cases) {
      const fanout = compareLoopQueryFanout({
        before: {
          complete: true,
          sites: item.before.map(
            ({ caller, site, name, file, line, multiplicity, loopBounds, callsPerIteration }) => ({
              functionIdentity: caller,
              siteIdentity: site,
              functionName: name,
              file,
              line,
              multiplicity,
              loopBounds,
              callsPerIteration,
            }),
          ),
        },
        after: {
          complete: true,
          sites: item.after.map(
            ({ caller, site, name, file, line, multiplicity, loopBounds, callsPerIteration }) => ({
              functionIdentity: caller,
              siteIdentity: site,
              functionName: name,
              file,
              line,
              multiplicity,
              loopBounds,
              callsPerIteration,
            }),
          ),
        },
      });
      const rowLimit = compareLoopQueryRowLimits({
        before: {
          complete: true,
          sites: item.before.map(({ caller, site, name, file, line, multiplicity, limit }) => ({
            functionIdentity: caller,
            siteIdentity: site,
            functionName: name,
            file,
            line,
            multiplicity,
            effectiveLimit: limit,
          })),
        },
        after: {
          complete: true,
          sites: item.after.map(({ caller, site, name, file, line, multiplicity, limit }) => ({
            functionIdentity: caller,
            siteIdentity: site,
            functionName: name,
            file,
            line,
            multiplicity,
            effectiveLimit: limit,
          })),
        },
      });
      expect(fanout.evidenceLevel).toBe('model_inferred');
      expect(rowLimit.evidenceLevel).toBe('model_inferred');
    }
  });
});
