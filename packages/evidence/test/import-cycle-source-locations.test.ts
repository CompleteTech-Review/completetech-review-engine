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
