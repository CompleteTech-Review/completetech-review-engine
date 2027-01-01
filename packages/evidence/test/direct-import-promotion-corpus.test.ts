import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareImportEntrypointDistance,
  IMPORT_ENTRYPOINT_DISTANCE_VERSION,
  type DirectImportTransition,
  type ImportDistanceSnapshot,
  type ImportEntrypointDistanceInput,
  type ImportEntrypointDistanceResult,
} from '../src/import-entrypoint-distance.js';

type CorpusCase = {
  id: string;
  kind: 'seeded' | 'clean' | 'inconclusive';
  input: ImportEntrypointDistanceInput;
  expected: Pick<ImportEntrypointDistanceResult, 'status' | 'diagnostics' | 'directTransitions'>;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/direct-import-promotion-corpus-v1/corpus.json',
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

function reverseSnapshot({ complete, modules }: ImportDistanceSnapshot): ImportDistanceSnapshot {
  return {
    complete,
    modules: modules.toReversed().map(({ module, imports }) => ({
      module,
      imports: imports.toReversed(),
    })),
  };
}

function importGraph(snapshot: ImportDistanceSnapshot) {
  return new Map(snapshot.modules.map(({ module, imports }) => [module, imports]));
}

function reachable(graph: ReadonlyMap<string, readonly string[]>, roots: readonly string[]) {
  const reached = new Set(roots);
  // Set iteration visits newly added modules once, even in a cycle.
  for (const module of reached) {
    for (const target of graph.get(module)!) reached.add(target);
  }
  return reached;
}

type Label = DirectImportTransition & { caseId: string };

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const match = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (match !== -1) remaining.splice(match, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ArchGuard direct import promotion corpus v1', () => {
  it('pins the corpus version, case identities and label counts', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('direct-import-promotion-corpus-v1');
    expect(corpus.agentId).toBe('archguard');
    expect(corpus.checkerVersion).toBe(IMPORT_ENTRYPOINT_DISTANCE_VERSION);
    expect(
      corpus.cases.map(({ id, kind, expected }) => [id, kind, expected.directTransitions.length]),
    ).toEqual([
      ['shared-targets-by-entrypoint', 'seeded', 2],
      ['cycle-entry-swap', 'seeded', 1],
      ['shortest-before-lexical-order', 'seeded', 1],
      ['new-target', 'clean', 0],
      ['unchanged-direct', 'clean', 0],
      ['shorter-but-indirect', 'clean', 0],
      ['new-to-entrypoint', 'clean', 0],
      ['incomplete-base', 'inconclusive', 0],
      ['incomplete-head', 'inconclusive', 0],
      ['unresolved-head-import', 'inconclusive', 0],
    ]);
  });

  it.each(corpus.cases)(
    '$id preserves exact attribution under input reversal',
    ({ kind, input, expected }) => {
      const before = structuredClone(input);
      const result = compareImportEntrypointDistance(input);
      expect(input).toEqual(before);
      expect(result).toEqual({
        ...expected,
        validatorVersion: corpus.checkerVersion,
        evidenceCeiling: 'static_tool',
      });
      expect(
        compareImportEntrypointDistance({
          entrypoints: input.entrypoints.toReversed(),
          base: reverseSnapshot(input.base),
          head: reverseSnapshot(input.head),
        }),
      ).toEqual(result);

      if (kind === 'inconclusive') {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toHaveLength(1);
        return;
      }
      expect(result.status).toBe('complete');
      expect(result.diagnostics).toEqual([]);
      const base = importGraph(input.base);
      const head = importGraph(input.head);
      expect(reachable(base, input.entrypoints)).toEqual(new Set(base.keys()));
      expect(reachable(head, input.entrypoints)).toEqual(new Set(head.keys()));
      if (kind === 'seeded') expect(new Set(head.keys())).toEqual(new Set(base.keys()));
    },
  );

  it('promotes a different shared dependency for each entrypoint', () => {
    const { input } = corpus.cases.find(({ id }) => id === 'shared-targets-by-entrypoint')!;
    const base = importGraph(input.base);
    const head = importGraph(input.head);
    for (const route of ['browse', 'search']) {
      expect(base.get('api')).toContain(route);
      expect(base.get(route)).toContain('catalog');
    }
    for (const entrypoint of ['api', 'worker']) {
      const before = reachable(base, [entrypoint]);
      expect(reachable(head, [entrypoint])).toEqual(before);
      for (const target of ['prices', 'stock']) {
        expect(before).toContain(target);
        expect(base.get(entrypoint)).not.toContain(target);
      }
    }
    const { directTransitions } = compareImportEntrypointDistance(input);
    expect(directTransitions.map(({ entrypoint, target }) => [entrypoint, target])).toEqual([
      ['api', 'stock'],
      ['worker', 'prices'],
    ]);
  });

  it('scores complete cases one to one and detects the wrong tied witness', () => {
    const labels: Label[] = [];
    const observations: Label[] = [];
    let scoredCases = 0;
    for (const { id, input, expected } of corpus.cases) {
      const result = compareImportEntrypointDistance(input);
      expect(result.status, id).toBe(expected.status);
      if (result.status === 'inconclusive') continue;
      scoredCases++;
      labels.push(...expected.directTransitions.map((label) => ({ caseId: id, ...label })));
      observations.push(...result.directTransitions.map((item) => ({ caseId: id, ...item })));
    }
    expect(scoredCases).toBe(7);
    expect(score(labels, observations)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const wrong = labels.map((label) =>
      label.caseId === 'shared-targets-by-entrypoint' && label.entrypoint === 'api'
        ? { ...label, previousWitness: ['api', 'search', 'catalog', 'stock'] }
        : label,
    );
    expect(score(wrong, observations)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
    expect(score(labels, [...observations, observations[0]!])).toEqual({
      truePositives: 4,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 4 / 5,
      recall: 1,
    });
  });
});
