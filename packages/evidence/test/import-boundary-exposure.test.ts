import { describe, expect, it } from 'vitest';
import type {
  DependencyCruiserViolation,
  ImportBoundarySnapshot,
  ImportModule,
} from '../src/import-boundary-delta.js';
import {
  IMPORT_BOUNDARY_EXPOSURE_VERSION,
  compareImportBoundaryExposure,
} from '../src/import-boundary-exposure.js';

const graph = (entries: Record<string, string[]>): ImportModule[] =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));

const snapshot = (
  entries: Record<string, string[]>,
  violations: DependencyCruiserViolation[] = [],
  complete = true,
): ImportBoundarySnapshot => ({
  complete,
  modules: graph(entries),
  violations,
});

describe('offline import boundary exposure', () => {
  it('detects a root newly reaching an already-existing direct violation with static_tool ceiling', () => {
    const violation: DependencyCruiserViolation = {
      rule: 'core-is-pure',
      source: 'packages/core/a.ts',
      target: 'packages/db/b.ts',
    };

    const result = compareImportBoundaryExposure({
      roots: ['apps/web/entry.ts'],
      base: snapshot(
        {
          'apps/web/entry.ts': [],
          'packages/mid/m.ts': ['packages/core/a.ts'],
          'packages/core/a.ts': ['packages/db/b.ts'],
          'packages/db/b.ts': [],
        },
        [violation],
      ),
      head: snapshot(
        {
          'apps/web/entry.ts': ['packages/mid/m.ts'],
          'packages/mid/m.ts': ['packages/core/a.ts'],
          'packages/core/a.ts': ['packages/db/b.ts'],
          'packages/db/b.ts': [],
        },
        [violation],
      ),
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteSnapshots: [],
      exposures: [
        {
          root: 'apps/web/entry.ts',
          rule: 'core-is-pure',
          source: 'packages/core/a.ts',
          target: 'packages/db/b.ts',
          violationStatus: 'persistent',
          witness: [
            'apps/web/entry.ts',
            'packages/mid/m.ts',
            'packages/core/a.ts',
            'packages/db/b.ts',
          ],
        },
      ],
    });
  });

  it('reports a root directly at a newly introduced violation with violationStatus new', () => {
    const result = compareImportBoundaryExposure({
      roots: ['a'],
      base: snapshot({ a: [], b: [] }),
      head: snapshot({ a: ['b'], b: [] }, [{ rule: 'no-a-to-b', source: 'a', target: 'b' }]),
    });

    expect(result.exposures).toEqual([
      {
        root: 'a',
        rule: 'no-a-to-b',
        source: 'a',
        target: 'b',
        violationStatus: 'new',
        witness: ['a', 'b'],
      },
    ]);
  });

  it('distinguishes reaching the restricted edge from reaching its target cleanly', () => {
    const violation: DependencyCruiserViolation = {
      rule: 'no-s-to-t',
      source: 's',
      target: 't',
    };

    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot({ root: ['t'], s: ['t'], t: [] }, [violation]),
      head: snapshot({ root: ['t', 's'], s: ['t'], t: [] }, [violation]),
    });

    expect(result.exposures).toEqual([
      {
        root: 'root',
        rule: 'no-s-to-t',
        source: 's',
        target: 't',
        violationStatus: 'persistent',
        witness: ['root', 's', 't'],
      },
    ]);
  });

  it('does not report a root that already reached the same violation in base even if one route is removed', () => {
    const violation: DependencyCruiserViolation = {
      rule: 'no-s-to-t',
      source: 's',
      target: 't',
    };

    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot({ root: ['a', 'b'], a: ['s'], b: ['s'], s: ['t'], t: [] }, [violation]),
      head: snapshot({ root: ['b'], a: ['s'], b: ['s'], s: ['t'], t: [] }, [violation]),
    });

    expect(result.exposures).toEqual([]);
  });

  it('treats a rule change on the same restricted edge as a new exposure', () => {
    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot({ root: ['s'], s: ['t'], t: [] }, [
        { rule: 'rule-old', source: 's', target: 't' },
      ]),
      head: snapshot({ root: ['s'], s: ['t'], t: [] }, [
        { rule: 'rule-new', source: 's', target: 't' },
      ]),
    });

    expect(result.exposures).toEqual([
      {
        root: 'root',
        rule: 'rule-new',
        source: 's',
        target: 't',
        violationStatus: 'new',
        witness: ['root', 's', 't'],
      },
    ]);
  });

  it('handles cycles and self-import violations without looping', () => {
    const selfViolation: DependencyCruiserViolation = {
      rule: 'no-self',
      source: 's',
      target: 's',
    };

    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot({ root: ['a'], a: ['b'], b: ['a'], s: ['s'] }, [selfViolation]),
      head: snapshot({ root: ['a'], a: ['b'], b: ['a', 's'], s: ['a', 's'] }, [selfViolation]),
    });

    expect(result.exposures).toEqual([
      {
        root: 'root',
        rule: 'no-self',
        source: 's',
        target: 's',
        violationStatus: 'persistent',
        witness: ['root', 'a', 'b', 's', 's'],
      },
    ]);
  });

  it('picks one deterministic shortest lexicographic witness across equal-length diamond chains without enumerating paths', () => {
    const layers = 20;
    const baseEntries: Record<string, string[]> = { root: [], s: ['t'], t: [] };
    const headEntries: Record<string, string[]> = { root: ['l0-a', 'l0-b'], s: ['t'], t: [] };
    for (let i = 0; i < layers; i++) {
      const a = `l${i}-a`;
      const b = `l${i}-b`;
      const next = i === layers - 1 ? ['s'] : [`l${i + 1}-a`, `l${i + 1}-b`];
      baseEntries[a] = next;
      baseEntries[b] = next;
      headEntries[a] = [...next].reverse();
      headEntries[b] = [...next].reverse();
    }
    const violation: DependencyCruiserViolation = { rule: 'r', source: 's', target: 't' };

    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot(baseEntries, [violation]),
      head: snapshot(headEntries, [violation]),
    });

    const expectedWitness = [
      'root',
      ...Array.from({ length: layers }, (_, i) => `l${i}-a`),
      's',
      't',
    ];
    expect(result.exposures).toEqual([
      {
        root: 'root',
        rule: 'r',
        source: 's',
        target: 't',
        violationStatus: 'persistent',
        witness: expectedWitness,
      },
    ]);
  });

  it('prefers strictly shorter routes over lexicographically smaller longer routes', () => {
    const violation: DependencyCruiserViolation = { rule: 'r', source: 's', target: 't' };

    const result = compareImportBoundaryExposure({
      roots: ['root'],
      base: snapshot({ root: [], a: ['b'], b: ['s'], z: ['s'], s: ['t'], t: [] }, [violation]),
      head: snapshot({ root: ['a', 'z'], a: ['b'], b: ['s'], z: ['s'], s: ['t'], t: [] }, [
        violation,
      ]),
    });

    expect(result.exposures[0]?.witness).toEqual(['root', 'z', 's', 't']);
  });

  it('is stable under reordered roots, modules, edges, violations and duplicates without mutating inputs', () => {
    const v1: DependencyCruiserViolation = { rule: 'r1', source: 's', target: 't' };
    const v2: DependencyCruiserViolation = { rule: 'r2', source: 's', target: 't' };
    const input = {
      roots: ['r-b', 'r-a', 'r-b'],
      base: snapshot({ 'r-a': [], 'r-b': [], s: ['t', 't'], t: [] }, [v1, v1]),
      head: snapshot({ 'r-a': ['s', 's'], 'r-b': ['s'], s: ['t'], t: [] }, [v2, v1, v1]),
    };
    const before = structuredClone(input);
    const expected = compareImportBoundaryExposure(input);
    const reordered = {
      roots: [...input.roots].reverse(),
      base: {
        ...input.base,
        modules: [...input.base.modules].reverse().map((m) => ({
          ...m,
          imports: [...m.imports].reverse(),
        })),
        violations: [...input.base.violations].reverse(),
      },
      head: {
        ...input.head,
        modules: [...input.head.modules].reverse().map((m) => ({
          ...m,
          imports: [...m.imports].reverse(),
        })),
        violations: [...input.head.violations].reverse(),
      },
    };

    expect(expected.exposures).toEqual([
      {
        root: 'r-a',
        rule: 'r1',
        source: 's',
        target: 't',
        violationStatus: 'persistent',
        witness: ['r-a', 's', 't'],
      },
      {
        root: 'r-a',
        rule: 'r2',
        source: 's',
        target: 't',
        violationStatus: 'new',
        witness: ['r-a', 's', 't'],
      },
      {
        root: 'r-b',
        rule: 'r1',
        source: 's',
        target: 't',
        violationStatus: 'persistent',
        witness: ['r-b', 's', 't'],
      },
      {
        root: 'r-b',
        rule: 'r2',
        source: 's',
        target: 't',
        violationStatus: 'new',
        witness: ['r-b', 's', 't'],
      },
    ]);
    expect(compareImportBoundaryExposure(reordered)).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('returns incomplete status and no exposures for mixed valid and incomplete evidence', () => {
    const valid = snapshot({ root: ['s'], s: ['t'], t: [] }, [
      { rule: 'r', source: 's', target: 't' },
    ]);
    const incomplete = snapshot({ root: [], s: ['t'], t: [] }, [], false);

    expect(
      compareImportBoundaryExposure({
        roots: ['root'],
        base: incomplete,
        head: valid,
      }),
    ).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteSnapshots: ['base'],
      exposures: [],
    });

    expect(
      compareImportBoundaryExposure({
        roots: ['root'],
        base: valid,
        head: incomplete,
      }),
    ).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteSnapshots: ['head'],
      exposures: [],
    });

    expect(
      compareImportBoundaryExposure({
        roots: ['root'],
        base: incomplete,
        head: incomplete,
      }),
    ).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteSnapshots: ['base', 'head'],
      exposures: [],
    });
  });

  it('does not infer rules or copy extra fields from inputs', () => {
    const result = compareImportBoundaryExposure({
      roots: ['packages/core/entry.ts'],
      base: snapshot({ 'packages/core/entry.ts': [], 'apps/web/b.ts': [] }),
      head: {
        complete: true,
        configPath: '.dependency-cruiser.cjs',
        modules: [
          {
            module: 'packages/core/entry.ts',
            imports: ['apps/web/b.ts'],
            note: 'secret module note',
          },
          { module: 'apps/web/b.ts', imports: [] },
        ],
        violations: [
          {
            rule: 'custom-rule',
            source: 'packages/core/entry.ts',
            target: 'apps/web/b.ts',
            comment: 'private comment',
          },
        ],
      },
    } as never);

    expect(result.exposures).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('secret module note');
    expect(JSON.stringify(result)).not.toContain('private comment');
    expect(JSON.stringify(result)).not.toContain('.dependency-cruiser.cjs');

    const unflagged = compareImportBoundaryExposure({
      roots: ['packages/core/entry.ts'],
      base: snapshot({ 'packages/core/entry.ts': [], 'apps/web/b.ts': [] }),
      head: snapshot({ 'packages/core/entry.ts': ['apps/web/b.ts'], 'apps/web/b.ts': [] }),
    });
    expect(unflagged.exposures).toEqual([]);
  });

  it('rejects malformed identities, missing roots, sparse arrays, dangling edges and oversized inputs', () => {
    const validSnap = snapshot({ a: ['b'], b: [] }, [{ rule: 'r', source: 'a', target: 'b' }]);
    const badInputs: unknown[] = [
      null,
      { roots: 'a', base: validSnap, head: validSnap },
      { roots: ['../escape'], base: validSnap, head: validSnap },
      { roots: ['a/./b'], base: validSnap, head: validSnap },
      { roots: ['a//b'], base: validSnap, head: validSnap },
      { roots: ['missing'], base: validSnap, head: validSnap },
      { roots: new Array(1), base: validSnap, head: validSnap },
      {
        roots: Array.from({ length: 1001 }, (_, i) => `r${i}`),
        base: validSnap,
        head: validSnap,
      },
      { roots: ['a'], base: { ...validSnap, complete: 'yes' }, head: validSnap },
      {
        roots: ['a'],
        base: snapshot({ a: ['missing'] }),
        head: validSnap,
      },
      {
        roots: ['a'],
        base: validSnap,
        head: snapshot({ a: [], b: [] }, [{ rule: 'r', source: 'a', target: 'b' }]),
      },
      {
        roots: ['a'],
        base: validSnap,
        head: snapshot({ a: ['b'], b: [] }, [{ rule: 'bad rule', source: 'a', target: 'b' }]),
      },
      {
        roots: ['a'],
        base: validSnap,
        head: {
          complete: false,
          modules: [{ module: '../bad', imports: [] }],
          violations: [],
        },
      },
    ];

    for (const bad of badInputs) {
      expect(() => compareImportBoundaryExposure(bad as never)).toThrow('invalid normalized input');
    }
  });
});
