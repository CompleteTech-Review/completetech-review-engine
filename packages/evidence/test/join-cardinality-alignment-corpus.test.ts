import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryJoinExpansion,
  type LoopQueryJoinExpansionDiagnostic as Diagnostic,
  type LoopQueryJoinExpansionJoin as Join,
  type LoopQueryJoinExpansionSite as Site,
} from '../src/loop-query-join-expansion.js';

type Seed = Omit<Site, 'joins'> & { population: string };
type PairedSite = Omit<Site, 'joins'> & { joins: [Join, Join] };
type Case = {
  id: string;
  before: Seed[];
  after: Seed[];
  expectedStatus: 'complete' | 'inconclusive';
  expected: Diagnostic[];
};
type Corpus = {
  version: number;
  parentCount: number;
  populations: Record<string, [Join, Join]>;
  cases: Case[];
};

const path = new URL(
  '../../../fixtures/evaluation/join-cardinality-alignment-corpus-v1/corpus.json',
  import.meta.url,
);
const { version, parentCount, populations, cases } = JSON.parse(
  readFileSync(path, 'utf8'),
) as Corpus;

function snapshot(seeds: Seed[]) {
  const sites = seeds.map(({ population, ...site }) => ({
    ...site,
    joins: populations[population]!,
  }));
  return { complete: true, sites };
}

function replay(item: Case) {
  return compareLoopQueryJoinExpansion({
    parentCount,
    before: snapshot(item.before),
    after: snapshot(item.after),
  });
}

// An absent child occupies a position in the joined tuple but has no collection row.
function children(count: number) {
  return count === 0 ? [null] : Array.from({ length: count }, (_, index) => index);
}

function enumerate({ file, line, joins }: PairedSite) {
  for (const join of joins) {
    expect(join.kind).toBe('left');
    expect(join.correlation).toBe('independent');
  }
  const [left, right] = joins;
  const tuples = [];
  for (let parent = 0; parent < parentCount; parent++) {
    for (const a of children(left.cardinalities[parent]!)) {
      for (const b of children(right.cardinalities[parent]!)) {
        tuples.push([parent, a, b]);
      }
    }
  }
  const collectionRows = joins
    .map(({ joinIdentity, cardinalities }) => ({
      joinIdentity,
      rows: cardinalities.reduce((sum, count) => sum + count, 0),
    }))
    .sort((a, b) => a.joinIdentity.localeCompare(b.joinIdentity));
  return { file, line, joinedRows: tuples.length, collectionRows };
}

function score(actual: readonly Diagnostic[], labels: readonly Diagnostic[]) {
  const remaining = [...labels];
  for (const prediction of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(prediction, label));
    if (index >= 0) remaining.splice(index, 1);
  }
  const tp = labels.length - remaining.length;
  return { tp, fp: actual.length - tp, fn: remaining.length };
}

describe('PerfLens join cardinality alignment corpus v1', () => {
  it('pins the cases and keeps enumeration limited to tiny pairs', () => {
    expect(version).toBe(1);
    expect(parentCount).toBe(3);
    expect(cases.map(({ id }) => id).sort()).toEqual([
      'align-backup',
      'align-main',
      'full-join',
      'inner-join',
      'one-to-one-clean',
      'right-join',
      'separate-peaks',
      'shared-site-across-functions',
      'shifted-site',
      'unknown-correlation',
    ]);
    for (const joins of Object.values(populations)) {
      expect(joins).toHaveLength(2);
      for (const join of joins) {
        expect(join.cardinalities).toHaveLength(parentCount);
        for (const count of join.cardinalities) {
          expect(Number.isInteger(count) && count >= 0 && count <= 4).toBe(true);
        }
      }
    }
  });

  it('derives complete labels by enumerating sibling tuples independently of the helper', () => {
    for (const item of cases) {
      if (item.expectedStatus !== 'complete') continue;
      const labels: Diagnostic[] = [];
      const previous = snapshot(item.before).sites;
      for (const current of snapshot(item.after).sites) {
        const { functionIdentity, siteIdentity, functionName } = current;
        const prior = previous.find(
          (site) =>
            site.functionIdentity === functionIdentity && site.siteIdentity === siteIdentity,
        );
        if (!prior) continue;
        const before = enumerate(prior);
        const after = enumerate(current);
        if (after.joinedRows > before.joinedRows) {
          labels.push({
            code: 'join-expansion-increased',
            functionIdentity,
            siteIdentity,
            functionName,
            before,
            after,
            evidenceLevel: 'model_inferred',
          });
        }
      }
      expect(score(labels, item.expected), item.id).toEqual({ tp: labels.length, fp: 0, fn: 0 });
    }
  });

  it('measures exact site diagnostics one to one on complete cases only', () => {
    let tp = 0,
      fp = 0,
      fn = 0,
      clean = 0,
      inconclusive = 0;
    for (const item of cases) {
      const result = replay(item);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (item.expectedStatus === 'inconclusive') {
        expect(item.expected, item.id).toEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toEqual(item.expected);
        inconclusive++;
        continue;
      }
      if (item.expected.length === 0) clean++;
      const counts = score(result.diagnostics, item.expected);
      expect(counts, item.id).toEqual({ tp: item.expected.length, fp: 0, fn: 0 });
      tp += counts.tp;
      fp += counts.fp;
      fn += counts.fn;
    }
    const predicted = tp + fp;
    const labeled = tp + fn;
    console.info('Join alignment replay', {
      tp,
      fp,
      fn,
      clean,
      inconclusive,
      precision: `${tp}/${predicted}`,
      recall: `${tp}/${labeled}`,
    });
    expect({ tp, fp, fn, predicted, labeled, clean, inconclusive }).toEqual({
      tp: 4,
      fp: 0,
      fn: 0,
      predicted: 4,
      labeled: 4,
      clean: 3,
      inconclusive: 4,
    });
    expect(tp / predicted).toBe(1);
    expect(tp / labeled).toBe(1);
  });

  it('preserves diagnostics under site, sibling and consistent parent reorderings', () => {
    const reverseInventory = (sites: Site[]) => ({
      complete: true,
      sites: sites.toReversed().map((site) => ({ ...site, joins: site.joins.toReversed() })),
    });
    const reverseParents = (sites: Site[]) => ({
      complete: true,
      sites: sites.map((site) => ({
        ...site,
        joins: site.joins.map((join) => ({
          ...join,
          cardinalities: join.cardinalities.toReversed(),
        })),
      })),
    });
    for (const item of cases) {
      const before = snapshot(item.before);
      const after = snapshot(item.after);
      const baseline = replay(item);
      for (const variant of [
        { before: reverseInventory(before.sites), after },
        { before, after: reverseInventory(after.sites) },
        { before: reverseParents(before.sites), after: reverseParents(after.sites) },
      ]) {
        expect(compareLoopQueryJoinExpansion({ parentCount, ...variant }), item.id).toEqual(
          baseline,
        );
      }
    }
  });

  it('gives no credit for the same growth assigned to the other site', () => {
    const main = cases.find(({ id }) => id === 'align-main')!;
    const backup = cases.find(({ id }) => id === 'align-backup')!;
    const [prediction] = replay(main).diagnostics;
    const [other] = replay(backup).diagnostics;
    if (
      prediction?.code !== 'join-expansion-increased' ||
      other?.code !== 'join-expansion-increased'
    )
      throw new Error('expected both aligned sites to grow');
    expect(prediction.before.collectionRows).toEqual(prediction.after.collectionRows);
    expect([prediction.before.joinedRows, prediction.after.joinedRows]).toEqual([8, 14]);
    expect(other).toEqual({ ...prediction, siteIdentity: 'backup' });
    expect(score([other], main.expected)).toEqual({ tp: 0, fp: 1, fn: 1 });
  });

  it('cannot use one function twice to satisfy two site labels', () => {
    const item = cases.find(({ id }) => id === 'shared-site-across-functions')!;
    const [first] = replay(item).diagnostics;
    expect(score([first!, first!], item.expected)).toEqual({ tp: 1, fp: 1, fn: 1 });
  });
});
