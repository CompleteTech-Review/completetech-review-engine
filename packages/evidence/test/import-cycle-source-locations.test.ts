import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareImportCycles, IMPORT_CYCLE_DELTA_VERSION } from '../src/import-cycle-delta.js';
import {
  IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION,
  locateImportCycleSources,
} from '../src/import-cycle-source-locations.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));

describe('import cycle source locations', () => {
  it('follows existing witness order and marks exactly which edges were added since base', () => {
    const base = graph({ a: ['b'], b: [] });
    const head = graph({ a: ['b'], b: ['a'] });
    const delta = compareImportCycles({ base, head });

    const result = locateImportCycleSources({
      base,
      head,
      headRevision: 'rev-head-1',
      inventory: {
        revision: 'rev-head-1',
        records: [
          { importer: 'a', target: 'b', file: 'src/a.ts', line: 2 },
          { importer: 'b', target: 'a', file: 'src/b.ts', line: 7 },
        ],
      },
    });

    expect(result.adapterVersion).toBe(IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION);
    expect(result.validatorVersion).toBe(IMPORT_CYCLE_DELTA_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.inventoryStatus).toBe('current');
    expect(result.locationCoverage).toBe('complete');
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.status).toBe(delta.cycles[0]?.status);
    expect(result.cycles[0]?.modules).toEqual(delta.cycles[0]?.modules);
    expect(result.cycles[0]?.witness).toEqual(delta.cycles[0]?.witness);
    expect(result.cycles[0]?.locationCoverage).toBe('complete');
    expect(result.cycles[0]?.edges).toEqual([
      {
        from: 'a',
        to: 'b',
        addedSinceBase: false,
        locations: [{ file: 'src/a.ts', line: 2 }],
        locationStatus: 'located',
        gapReason: null,
      },
      {
        from: 'b',
        to: 'a',
        addedSinceBase: true,
        locations: [{ file: 'src/b.ts', line: 7 }],
        locationStatus: 'located',
        gapReason: null,
      },
    ]);
  });

  it('tracks added edges accurately on merged and existing cycles', () => {
    const base = graph({ a: ['b'], b: ['a'], c: ['c'] });
    const head = graph({ a: ['b'], b: ['a', 'c'], c: ['c', 'a'] });

    const result = locateImportCycleSources({
      base,
      head,
      headRevision: 'head-merge',
      inventory: {
        revision: 'head-merge',
        records: [
          { importer: 'b', target: 'c', file: 'src/b.ts', line: 4 },
          { importer: 'c', target: 'a', file: 'src/c.ts', line: 9 },
          { importer: 'a', target: 'b', file: 'src/a.ts', line: 1 },
        ],
      },
    });

    expect(result.cycles).toEqual([
      {
        status: 'new',
        modules: ['a', 'b', 'c'],
        witness: ['b', 'c', 'a', 'b'],
        locationCoverage: 'complete',
        edges: [
          {
            from: 'b',
            to: 'c',
            addedSinceBase: true,
            locations: [{ file: 'src/b.ts', line: 4 }],
            locationStatus: 'located',
            gapReason: null,
          },
          {
            from: 'c',
            to: 'a',
            addedSinceBase: true,
            locations: [{ file: 'src/c.ts', line: 9 }],
            locationStatus: 'located',
            gapReason: null,
          },
          {
            from: 'a',
            to: 'b',
            addedSinceBase: false,
            locations: [{ file: 'src/a.ts', line: 1 }],
            locationStatus: 'located',
            gapReason: null,
          },
        ],
      },
    ]);
  });

  it('attaches all distinct matching sites for multiple imports of one target and deduplicates repeats', () => {
    const result = locateImportCycleSources({
      base: graph({ a: [], b: ['a'] }),
      head: graph({ a: ['b', 'b'], b: ['a'] }),
      headRevision: 'rev-multi',
      inventory: {
        revision: 'rev-multi',
        records: [
          { importer: 'a', target: 'b', file: 'src/a/part2.ts', line: 12 },
          { importer: 'a', target: 'b', file: 'src/a/part1.ts', line: 5, column: 3 },
          { importer: 'a', target: 'b', file: 'src/a/part1.ts', line: 5 },
          { importer: 'a', target: 'b', file: 'src/a/part1.ts', line: 5, column: 3 },
          { importer: 'b', target: 'a', file: 'src/b.ts', line: 1 },
        ],
      },
    });

    expect(result.cycles[0]?.edges[0]).toEqual({
      from: 'a',
      to: 'b',
      addedSinceBase: true,
      locations: [
        { file: 'src/a/part1.ts', line: 5 },
        { file: 'src/a/part1.ts', line: 5, column: 3 },
        { file: 'src/a/part2.ts', line: 12 },
      ],
      locationStatus: 'located',
      gapReason: null,
    });
  });

  it('matches caller-resolved aliases without inferring module identities from filenames', () => {
    const result = locateImportCycleSources({
      base: graph({ '@app/alpha': ['@app/beta'], '@app/beta': [] }),
      head: graph({ '@app/alpha': ['@app/beta'], '@app/beta': ['@app/alpha'] }),
      headRevision: 'rev-alias',
      inventory: {
        revision: 'rev-alias',
        records: [
          {
            importer: '@app/alpha',
            target: '@app/beta',
            file: 'packages/web/src/features/one/entry.ts',
            line: 3,
          },
          {
            importer: '@app/beta',
            target: '@app/alpha',
            file: 'packages/web/src/features/two/entry.ts',
            line: 8,
          },
          // Filename looks like '@app/alpha', but resolved target is different; must not match.
          {
            importer: '@app/beta',
            target: '@app/gamma',
            file: 'src/@app/alpha.ts',
            line: 1,
          },
        ],
      },
    });

    expect(result.locationCoverage).toBe('complete');
    expect(result.cycles[0]?.edges[0]?.locations).toEqual([
      { file: 'packages/web/src/features/one/entry.ts', line: 3 },
    ]);
    expect(result.cycles[0]?.edges[1]?.locations).toEqual([
      { file: 'packages/web/src/features/two/entry.ts', line: 8 },
    ]);
  });

  it('retains cycles and refuses to attach sites when inventory revision is stale', () => {
    const result = locateImportCycleSources({
      base: graph({ a: ['b'], b: [] }),
      head: graph({ a: ['b'], b: ['a'] }),
      headRevision: 'rev-head-2',
      inventory: {
        revision: 'rev-head-1',
        records: [
          { importer: 'a', target: 'b', file: 'src/a.ts', line: 1 },
          { importer: 'b', target: 'a', file: 'src/b.ts', line: 1 },
        ],
      },
    });

    expect(result.headRevision).toBe('rev-head-2');
    expect(result.inventoryRevision).toBe('rev-head-1');
    expect(result.inventoryStatus).toBe('stale');
    expect(result.locationCoverage).toBe('missing');
    expect(result.cycles).toEqual([
      {
        status: 'new',
        modules: ['a', 'b'],
        witness: ['a', 'b', 'a'],
        locationCoverage: 'missing',
        edges: [
          {
            from: 'a',
            to: 'b',
            addedSinceBase: false,
            locations: [],
            locationStatus: 'missing',
            gapReason: 'stale_inventory',
          },
          {
            from: 'b',
            to: 'a',
            addedSinceBase: true,
            locations: [],
            locationStatus: 'missing',
            gapReason: 'stale_inventory',
          },
        ],
      },
    ]);
  });

  it('handles both new and existing self cycles', () => {
    const result = locateImportCycleSources({
      base: graph({ keep: ['keep'], fresh: [] }),
      head: graph({ keep: ['keep'], fresh: ['fresh'] }),
      headRevision: 'rev-self',
      inventory: {
        revision: 'rev-self',
        records: [
          { importer: 'keep', target: 'keep', file: 'src/keep.ts', line: 2 },
          { importer: 'fresh', target: 'fresh', file: 'src/fresh.ts', line: 11 },
        ],
      },
    });

    expect(result.cycles).toEqual([
      {
        status: 'new',
        modules: ['fresh'],
        witness: ['fresh', 'fresh'],
        locationCoverage: 'complete',
        edges: [
          {
            from: 'fresh',
            to: 'fresh',
            addedSinceBase: true,
            locations: [{ file: 'src/fresh.ts', line: 11 }],
            locationStatus: 'located',
            gapReason: null,
          },
        ],
      },
      {
        status: 'existing',
        modules: ['keep'],
        witness: ['keep', 'keep'],
        locationCoverage: 'complete',
        edges: [
          {
            from: 'keep',
            to: 'keep',
            addedSinceBase: false,
            locations: [{ file: 'src/keep.ts', line: 2 }],
            locationStatus: 'located',
            gapReason: null,
          },
        ],
      },
    ]);
  });

  it('retains cycles and marks explicit gaps when location coverage is incomplete', () => {
    const result = locateImportCycleSources({
      base: graph({ a: ['b'], b: ['c'], c: [] }),
      head: graph({ a: ['b'], b: ['c'], c: ['a'] }),
      headRevision: 'rev-gap',
      inventory: {
        revision: 'rev-gap',
        records: [{ importer: 'a', target: 'b', file: 'src/a.ts', line: 3 }],
      },
    });

    expect(result.inventoryStatus).toBe('current');
    expect(result.locationCoverage).toBe('partial');
    expect(result.cycles).toEqual([
      {
        status: 'new',
        modules: ['a', 'b', 'c'],
        witness: ['a', 'b', 'c', 'a'],
        locationCoverage: 'partial',
        edges: [
          {
            from: 'a',
            to: 'b',
            addedSinceBase: false,
            locations: [{ file: 'src/a.ts', line: 3 }],
            locationStatus: 'located',
            gapReason: null,
          },
          {
            from: 'b',
            to: 'c',
            addedSinceBase: false,
            locations: [],
            locationStatus: 'missing',
            gapReason: 'no_matching_site',
          },
          {
            from: 'c',
            to: 'a',
            addedSinceBase: true,
            locations: [],
            locationStatus: 'missing',
            gapReason: 'no_matching_site',
          },
        ],
      },
    ]);
  });

  it('is stable under reordered inputs and does not mutate caller data', () => {
    const input = {
      base: graph({ a: ['b', 'c'], b: [], c: [] }),
      head: graph({ a: ['b', 'c'], b: ['a'], c: ['a'] }),
      headRevision: 'rev-order',
      inventory: {
        revision: 'rev-order',
        records: [
          { importer: 'a', target: 'b', file: 'src/a1.ts', line: 2 },
          { importer: 'a', target: 'b', file: 'src/a2.ts', line: 9 },
          { importer: 'b', target: 'a', file: 'src/b.ts', line: 4 },
        ],
      },
    };
    const snapshot = structuredClone(input);
    const expected = locateImportCycleSources(input);

    const reordered = {
      base: [...input.base].reverse().map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      head: [...input.head].reverse().map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      headRevision: input.headRevision,
      inventory: {
        revision: input.inventory.revision,
        records: [...input.inventory.records].reverse(),
      },
    };

    expect(locateImportCycleSources(reordered)).toEqual(expected);
    expect(input).toEqual(snapshot);
  });

  it('reports complete coverage when no cycles exist in head', () => {
    const result = locateImportCycleSources({
      base: graph({ a: [] }),
      head: graph({ a: ['b'], b: [] }),
      headRevision: 'rev-empty',
      inventory: {
        revision: 'rev-empty',
        records: [{ importer: 'a', target: 'b', file: 'src/a.ts', line: 1 }],
      },
    });

    expect(result.cycles).toEqual([]);
    expect(result.locationCoverage).toBe('complete');
  });

  it('rejects malformed, unsafe, sparse, and oversized inventory inputs without echoing data', () => {
    const validBase = graph({ a: [] });
    const validHead = graph({ a: ['a'] });

    for (const bad of [
      null,
      {
        base: validBase,
        head: validHead,
        headRevision: '../bad',
        inventory: { revision: 'rev-1', records: [] },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: { revision: 'bad revision with spaces', records: [] },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: { revision: 'rev-1', records: new Array(1) },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: {
          revision: 'rev-1',
          records: [{ importer: 'a', target: 'a', file: '../secret.ts', line: 1 }],
        },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: {
          revision: 'rev-1',
          records: [{ importer: 'a', target: 'a', file: 'src/a.ts', line: 0 }],
        },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: {
          revision: 'rev-1',
          records: [{ importer: 'a', target: 'a', file: 'src/a.ts', line: 1, column: -2 }],
        },
      },
      {
        base: validBase,
        head: validHead,
        headRevision: 'rev-1',
        inventory: {
          revision: 'rev-1',
          records: Array.from({ length: 10001 }, () => ({
            importer: 'a',
            target: 'a',
            file: 'src/a.ts',
            line: 1,
          })),
        },
      },
    ]) {
      expect(() => locateImportCycleSources(bad as never)).toThrow(
        'invalid import cycle source location input',
      );
    }
  });

  it('ignores extra fields on input objects and records without copying them into output', () => {
    const result = locateImportCycleSources({
      base: graph({ a: [] }),
      head: graph({ a: ['a'] }),
      headRevision: 'rev-extra',
      extraTop: 'should-not-appear',
      inventory: {
        revision: 'rev-extra',
        extraInv: 'should-not-appear',
        records: [
          {
            importer: 'a',
            target: 'a',
            file: 'src/a.ts',
            line: 1,
            snippet: 'private source snippet',
          },
        ],
      },
    } as never);

    expect(JSON.stringify(result)).not.toContain('should-not-appear');
    expect(JSON.stringify(result)).not.toContain('private source snippet');
  });

  it('delegates graph validation to compareImportCycles', () => {
    expect(() =>
      locateImportCycleSources({
        base: [],
        head: graph({ a: ['missing'] }),
        headRevision: 'rev-bad-graph',
        inventory: { revision: 'rev-bad-graph', records: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});

type CorpusEdge = { from: string; to: string };
type CorpusLocation = CorpusEdge & { file: string; line: number; column?: number };
type CorpusUnavailable = CorpusEdge & { reason: 'no_matching_site' | 'stale_inventory' };
type CorpusCase = {
  id: string;
  description: string;
  base: ReturnType<typeof graph>;
  head: ReturnType<typeof graph>;
  headRevision: string;
  inventory: {
    revision: string;
    records: Array<{
      importer: string;
      target: string;
      file: string;
      line: number;
      column?: number;
    }>;
  };
  expected: {
    witnessEdges: CorpusEdge[];
    cycleStatuses: Array<'new' | 'existing'>;
    locations: CorpusLocation[];
    unavailable: CorpusUnavailable[];
  };
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cycle-location-corpus-v1/corpus.json', import.meta.url),
);

function scoreOneToOne<T>(expected: readonly T[], actual: readonly T[]): Score {
  const remaining = expected.map((item) => JSON.stringify(item));
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(JSON.stringify(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function loadCycleLocationCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('cycle-location-corpus-v1');
  expect(corpus.checkerVersion).toBe(IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION);
  expect(corpus.scope).toMatch(/synthetic.*no source parsing/i);
  expect(new Set(corpus.cases.map((entry) => entry.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('cycle location corpus v1', () => {
  it('matches independently labeled witness edges and source coordinates one to one', () => {
    const corpus = loadCycleLocationCorpus();
    const expectedEdges: Array<CorpusEdge & { caseId: string }> = [];
    const actualEdges: Array<CorpusEdge & { caseId: string }> = [];
    const expectedLocations: Array<CorpusLocation & { caseId: string }> = [];
    const actualLocations: Array<CorpusLocation & { caseId: string }> = [];
    const unavailable: Array<CorpusUnavailable & { caseId: string }> = [];
    const staleCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      const result = locateImportCycleSources(entry);
      expect(result.adapterVersion).toBe(IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION);
      expect(
        result.cycles.map(({ status }) => status),
        `${entry.id}: cycle status`,
      ).toEqual(entry.expected.cycleStatuses);
      const actualCaseEdges = result.cycles.flatMap((cycle) =>
        cycle.edges.map(({ from, to }) => ({ caseId: entry.id, from, to })),
      );
      const actualCaseLocations = result.cycles.flatMap((cycle) =>
        cycle.edges.flatMap((edge) =>
          edge.locations.map(({ file, line, column }) => ({
            caseId: entry.id,
            from: edge.from,
            to: edge.to,
            file,
            line,
            ...(column === undefined ? {} : { column }),
          })),
        ),
      );
      const expectedCaseEdges = entry.expected.witnessEdges.map((edge) => ({
        caseId: entry.id,
        ...edge,
      }));
      const expectedCaseLocations = entry.expected.locations.map((location) => ({
        caseId: entry.id,
        ...location,
      }));
      const actualUnavailable = result.cycles.flatMap((cycle) =>
        cycle.edges.flatMap((edge) =>
          edge.locationStatus === 'missing'
            ? [{ caseId: entry.id, from: edge.from, to: edge.to, reason: edge.gapReason! }]
            : [],
        ),
      );
      const expectedUnavailable = entry.expected.unavailable.map((gap) => ({
        caseId: entry.id,
        ...gap,
      }));

      expect(scoreOneToOne(expectedCaseEdges, actualCaseEdges), entry.id).toEqual({
        truePositives: expectedCaseEdges.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: expectedCaseEdges.length === 0 ? null : 1,
        recall: expectedCaseEdges.length === 0 ? null : 1,
      });
      expect(
        scoreOneToOne(expectedCaseLocations, actualCaseLocations),
        `${entry.id}: locations`,
      ).toEqual({
        truePositives: expectedCaseLocations.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: expectedCaseLocations.length === 0 ? null : 1,
        recall: expectedCaseLocations.length === 0 ? null : 1,
      });
      expect(actualUnavailable, `${entry.id}: unavailable`).toEqual(expectedUnavailable);
      expect(result.inventoryStatus).toBe(
        entry.inventory.revision === entry.headRevision ? 'current' : 'stale',
      );
      if (result.inventoryStatus === 'stale') staleCaseIds.push(entry.id);

      expectedEdges.push(...expectedCaseEdges);
      actualEdges.push(...actualCaseEdges);
      expectedLocations.push(...expectedCaseLocations);
      actualLocations.push(...actualCaseLocations);
      unavailable.push(...actualUnavailable);
    }

    const edgeScore = scoreOneToOne(expectedEdges, actualEdges);
    const locationScore = scoreOneToOne(expectedLocations, actualLocations);
    console.info('cycle-location-corpus-v1 scores', {
      witnessEdges: edgeScore,
      fileCoordinates: locationScore,
      unavailableCount: unavailable.length,
      unavailableCaseIds: [...new Set(unavailable.map(({ caseId }) => caseId))],
      staleCaseIds,
    });
    expect(edgeScore).toEqual({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(locationScore).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(3);
    expect(staleCaseIds).toEqual(['mismatched-inventory-revision']);
  });

  it('scores a correct witness edge at an altered file coordinate as a false positive and miss', () => {
    const expected: CorpusLocation[] = [{ from: 'a', to: 'b', file: 'src/a.ts', line: 10 }];
    const alteredActual: CorpusLocation[] = [
      { from: 'a', to: 'b', file: 'src/wrong.ts', line: 10 },
    ];
    expect(scoreOneToOne(expected, alteredActual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
