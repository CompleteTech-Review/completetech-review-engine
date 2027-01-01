import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GoImportRevision } from '../src/go-import-graph.js';
import {
  detectGoImportPathShortening,
  type GoImportBuildProfile,
  type GoImportPathShorteningResult,
} from '../src/go-import-path-shortening.js';

type CorpusCase = {
  id: string;
  kind: 'defect' | 'clean';
  base: GoImportRevision;
  head: GoImportRevision;
  expected: GoImportPathShorteningResult;
};
type Corpus = { version: number; profile: GoImportBuildProfile; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/go-import-shortcuts-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function findingKeys(result: GoImportPathShorteningResult): string[] {
  return result.status === 'complete' ? result.shortenings.map((item) => JSON.stringify(item)) : [];
}

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    truePositives += 1;
    unmatched.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: unmatched.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function scoreCases(expected: readonly string[][], actual: readonly string[][]) {
  const totals = expected.reduce(
    (sum, labels, index) => {
      const result = score(labels, actual[index]!);
      return {
        truePositives: sum.truePositives + result.truePositives,
        falsePositives: sum.falsePositives + result.falsePositives,
        misses: sum.misses + result.misses,
        expected: sum.expected + labels.length,
        actual: sum.actual + actual[index]!.length,
      };
    },
    { truePositives: 0, falsePositives: 0, misses: 0, expected: 0, actual: 0 },
  );
  return {
    truePositives: totals.truePositives,
    falsePositives: totals.falsePositives,
    misses: totals.misses,
    precision: totals.actual ? totals.truePositives / totals.actual : null,
    recall: totals.expected ? totals.truePositives / totals.expected : null,
  };
}

function shuffled(revision: GoImportRevision): GoImportRevision {
  return {
    inventory: {
      complete: revision.inventory.complete,
      packages: [...revision.inventory.packages]
        .reverse()
        .map((pkg) => ({ ...pkg, imports: [...pkg.imports].reverse() })),
    },
    inScope: [...revision.inScope].reverse(),
    externalDependencies: [...revision.externalDependencies].reverse(),
  };
}

describe('Go import shortcuts corpus v1', () => {
  it('replays every labeled PR result, checks shuffled tie breaking, and scores exact matches', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'diamond-equal-shortest-routes',
        'new-direct-bypass',
        'new-reachability-is-not-shortening',
        'unchanged-distance-with-equal-alternatives',
      ].sort(),
    );
    expect(corpus.cases.filter(({ kind }) => kind === 'defect')).toHaveLength(2);
    expect(corpus.cases.filter(({ kind }) => kind === 'clean')).toHaveLength(2);

    const expected: string[][] = [];
    const actual: string[][] = [];
    for (const item of corpus.cases) {
      const result = detectGoImportPathShortening({
        base: item.base,
        head: item.head,
        baseProfile: corpus.profile,
        headProfile: corpus.profile,
        scopeConfirmed: true,
      });
      expect(result, item.id).toEqual(item.expected);
      expected.push(findingKeys(item.expected));
      actual.push(findingKeys(result));
    }

    const diamond = corpus.cases.find(({ id }) => id === 'diamond-equal-shortest-routes')!;
    const shuffledDiamond = detectGoImportPathShortening({
      base: shuffled(diamond.base),
      head: shuffled(diamond.head),
      baseProfile: corpus.profile,
      headProfile: corpus.profile,
      scopeConfirmed: true,
    });
    expect(shuffledDiamond).toEqual(diamond.expected);

    const baseline = scoreCases(expected, actual);
    expect(baseline).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    const duplicateActual = actual.map((findings) => [...findings]);
    duplicateActual[0]!.push(actual[0]![0]!);
    const duplicateInjected = scoreCases(expected, duplicateActual);
    expect(duplicateInjected).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    const droppedActual = actual.map((findings) => [...findings]);
    droppedActual[0]!.shift();
    const trueResultDropped = scoreCases(expected, droppedActual);
    expect(trueResultDropped).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
    console.info('Go import shortcuts exact corpus scores', {
      cases: corpus.cases.length,
      baseline,
      duplicateInjected,
      trueResultDropped,
    });
  });
});
