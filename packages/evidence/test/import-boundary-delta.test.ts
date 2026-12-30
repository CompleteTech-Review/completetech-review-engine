import { describe, expect, it } from 'vitest';
import {
  IMPORT_BOUNDARY_DELTA_VERSION,
  compareImportBoundaries,
  type DependencyCruiserViolation,
  type ImportBoundarySnapshot,
  type ImportModule,
} from '../src/import-boundary-delta.js';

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

describe('offline import boundary delta', () => {
  it('detects a newly introduced acyclic forbidden edge with static_tool ceiling', () => {
    const result = compareImportBoundaries({
      base: snapshot({ 'packages/core/a.ts': [], 'packages/db/b.ts': [] }),
      head: snapshot({ 'packages/core/a.ts': ['packages/db/b.ts'], 'packages/db/b.ts': [] }, [
        { rule: 'core-is-pure', source: 'packages/core/a.ts', target: 'packages/db/b.ts' },
      ]),
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [
        {
          status: 'new',
          rule: 'core-is-pure',
          source: 'packages/core/a.ts',
          target: 'packages/db/b.ts',
        },
      ],
    });
  });

  it('reports an unchanged violation as persistent', () => {
    const violation: DependencyCruiserViolation = {
      rule: 'no-package-to-app',
      source: 'packages/ui/index.ts',
      target: 'apps/web/main.ts',
    };
    const result = compareImportBoundaries({
      base: snapshot({ 'packages/ui/index.ts': ['apps/web/main.ts'], 'apps/web/main.ts': [] }, [
        violation,
      ]),
      head: snapshot({ 'packages/ui/index.ts': ['apps/web/main.ts'], 'apps/web/main.ts': [] }, [
        violation,
      ]),
    });

    expect(result.violations).toEqual([{ status: 'persistent', ...violation }]);
  });

  it('treats a rule change on the same edge as a new violation and omits the old rule', () => {
    const result = compareImportBoundaries({
      base: snapshot({ a: ['b'], b: [] }, [{ rule: 'rule-old', source: 'a', target: 'b' }]),
      head: snapshot({ a: ['b'], b: [] }, [{ rule: 'rule-new', source: 'a', target: 'b' }]),
    });

    expect(result.violations).toEqual([
      { status: 'new', rule: 'rule-new', source: 'a', target: 'b' },
    ]);
  });

  it('omits a violation when the forbidden dependency is removed', () => {
    const result = compareImportBoundaries({
      base: snapshot({ a: ['b'], b: [] }, [{ rule: 'no-a-to-b', source: 'a', target: 'b' }]),
      head: snapshot({ a: [], b: [] }, []),
    });

    expect(result.violations).toEqual([]);
  });

  it('is stable under reordered records, edges, violations and duplicates without mutating inputs', () => {
    const input = {
      base: snapshot(
        {
          a: ['b', 'b'],
          b: [],
          c: ['b'],
        },
        [
          { rule: 'r1', source: 'a', target: 'b' },
          { rule: 'r1', source: 'a', target: 'b' },
        ],
      ),
      head: snapshot(
        {
          a: ['b', 'c', 'b'],
          b: [],
          c: ['b', 'b'],
        },
        [
          { rule: 'r2', source: 'c', target: 'b' },
          { rule: 'r1', source: 'a', target: 'b' },
          { rule: 'r1', source: 'c', target: 'b' },
          { rule: 'r1', source: 'a', target: 'b' },
        ],
      ),
    };
    const before = structuredClone(input);
    const expected = compareImportBoundaries(input);
    const reordered = {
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

    expect(expected.violations).toEqual([
      { status: 'persistent', rule: 'r1', source: 'a', target: 'b' },
      { status: 'new', rule: 'r1', source: 'c', target: 'b' },
      { status: 'new', rule: 'r2', source: 'c', target: 'b' },
    ]);
    expect(compareImportBoundaries(reordered)).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('keeps exact case-sensitive module and rule identities', () => {
    const result = compareImportBoundaries({
      base: snapshot({ 'src/Core/a.ts': ['src/Db/b.ts'], 'src/Db/b.ts': [] }, [
        { rule: 'Core-Rule', source: 'src/Core/a.ts', target: 'src/Db/b.ts' },
      ]),
      head: snapshot(
        {
          'src/Core/a.ts': ['src/Db/b.ts'],
          'src/Db/b.ts': [],
          'src/core/a.ts': ['src/db/b.ts'],
          'src/db/b.ts': [],
        },
        [
          { rule: 'core-rule', source: 'src/Core/a.ts', target: 'src/Db/b.ts' },
          { rule: 'Core-Rule', source: 'src/core/a.ts', target: 'src/db/b.ts' },
        ],
      ),
    });

    expect(result.violations).toEqual([
      { status: 'new', rule: 'Core-Rule', source: 'src/core/a.ts', target: 'src/db/b.ts' },
      { status: 'new', rule: 'core-rule', source: 'src/Core/a.ts', target: 'src/Db/b.ts' },
    ]);
  });

  it('does not infer rules from directory names or copy extra report data', () => {
    const result = compareImportBoundaries({
      base: snapshot({ 'packages/core/a.ts': [], 'apps/web/b.ts': [] }),
      head: {
        complete: true,
        configPath: '.dependency-cruiser.cjs',
        modules: [
          {
            module: 'packages/core/a.ts',
            imports: ['apps/web/b.ts'],
            message: 'secret module note',
          },
          { module: 'apps/web/b.ts', imports: [] },
        ],
        violations: [
          {
            rule: 'custom-rule',
            source: 'packages/core/a.ts',
            target: 'apps/web/b.ts',
            comment: 'private comment',
          },
        ],
      },
    } as never);

    expect(result.violations).toEqual([
      {
        status: 'new',
        rule: 'custom-rule',
        source: 'packages/core/a.ts',
        target: 'apps/web/b.ts',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret module note');
    expect(JSON.stringify(result)).not.toContain('private comment');
    expect(JSON.stringify(result)).not.toContain('.dependency-cruiser.cjs');

    const unflagged = compareImportBoundaries({
      base: snapshot({ 'packages/core/a.ts': [], 'apps/web/b.ts': [] }),
      head: snapshot({ 'packages/core/a.ts': ['apps/web/b.ts'], 'apps/web/b.ts': [] }),
    });
    expect(unflagged.violations).toEqual([]);
  });

  it('rejects incomplete reports with a fixed diagnostic', () => {
    expect(() =>
      compareImportBoundaries({
        base: snapshot({ a: [] }, [], false),
        head: snapshot({ a: [] }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareImportBoundaries({
        base: snapshot({ a: [] }),
        head: snapshot({ a: [] }, [], false),
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects dangling violation endpoints and missing edges in either snapshot', () => {
    const cases: ImportBoundarySnapshot[] = [
      // Violation source not in modules
      snapshot({ b: [] }, [{ rule: 'r', source: 'missing-src', target: 'b' }]),
      // Violation target not in modules
      snapshot({ a: [] }, [{ rule: 'r', source: 'a', target: 'missing-tgt' }]),
      // Both endpoints exist, but direct edge does not exist
      snapshot({ a: [], b: [] }, [{ rule: 'r', source: 'a', target: 'b' }]),
      // Direct edge in wrong direction
      snapshot({ a: [], b: ['a'] }, [{ rule: 'r', source: 'a', target: 'b' }]),
      // Dangling import edge target
      snapshot({ a: ['missing'] }),
    ];

    for (const bad of cases) {
      expect(() =>
        compareImportBoundaries({
          base: snapshot({}),
          head: bad,
        }),
      ).toThrow('invalid normalized input');
      expect(() =>
        compareImportBoundaries({
          base: bad,
          head: snapshot({}),
        }),
      ).toThrow('invalid normalized input');
    }
  });

  it('rejects malformed, duplicate-module, unsafe, sparse and oversized inputs without echoing them', () => {
    const badSnapshots: unknown[] = [
      null,
      { complete: 'yes', modules: [], violations: [] },
      {
        complete: true,
        modules: [
          { module: 'a', imports: [] },
          { module: 'a', imports: [] },
        ],
        violations: [],
      },
      snapshot({ '../private': [] }),
      snapshot({ 'a/./b': [] }),
      snapshot({ 'a//b': [] }),
      snapshot({ a: ['b'] }, [{ rule: 'bad rule', source: 'a', target: 'b' }]),
      snapshot({ a: ['b'] }, [{ rule: '../escape', source: 'a', target: 'b' }]),
      snapshot({ a: ['b'] }, [{ rule: '', source: 'a', target: 'b' }]),
      { complete: true, modules: new Array(1), violations: [] },
      { complete: true, modules: [{ module: 'a', imports: new Array(1) }], violations: [] },
      { complete: true, modules: [{ module: 'a', imports: ['a'] }], violations: new Array(1) },
      {
        complete: true,
        modules: Array.from({ length: 1001 }, (_, i) => ({ module: `m${i}`, imports: [] })),
        violations: [],
      },
      snapshot({ a: Array(10001).fill('a') }),
      snapshot(
        { a: ['a'] },
        Array.from({ length: 10001 }, () => ({ rule: 'r', source: 'a', target: 'a' })),
      ),
    ];

    for (const bad of badSnapshots) {
      expect(() => compareImportBoundaries({ base: snapshot({}), head: bad } as never)).toThrow(
        'invalid normalized input',
      );
    }
  });
});
