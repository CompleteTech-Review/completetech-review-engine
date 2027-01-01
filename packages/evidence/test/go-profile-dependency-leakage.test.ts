import { describe, expect, it } from 'vitest';
import type { GoProfileObservation } from '../src/go-build-profile-cycles.js';
import type { GoImportRevision } from '../src/go-import-graph.js';
import {
  compareGoProfileDependencyLeakage,
  type GoProfilePairComparison,
} from '../src/go-profile-dependency-leakage.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
  complete = true,
): GoImportRevision => ({
  inventory: { complete, packages },
  inScope,
  externalDependencies,
});

const observation = (
  targetOS: string,
  architecture: string,
  buildTags: string[],
  value: GoImportRevision,
): GoProfileObservation => ({
  targetOS,
  architecture,
  buildTags,
  revision: value,
});

const pair = (
  standard: GoProfileObservation extends infer _ ? GoProfilePairComparison['standard'] : never,
  comparison: GoProfilePairComparison['comparison'],
  entryPackages: string[],
): GoProfilePairComparison => ({ standard, comparison, entryPackages });

describe('Go profile dependency leakage comparison', () => {
  it('detects a newly reachable transitive dependency confined to a comparison profile', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/core'] },
        { importPath: 'example/core', imports: [] },
        { importPath: 'example/mid', imports: ['example/winonly'] },
        { importPath: 'example/winonly', imports: [] },
      ],
      ['example/cmd', 'example/core', 'example/mid', 'example/winonly'],
    );
    const stdHead = revision(
      [
        { importPath: 'example/cmd', imports: ['example/core'] },
        { importPath: 'example/core', imports: ['example/mid'] },
        { importPath: 'example/mid', imports: ['example/winonly'] },
        { importPath: 'example/winonly', imports: [] },
      ],
      ['example/cmd', 'example/core', 'example/mid', 'example/winonly'],
    );
    const winBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/mid'] },
        { importPath: 'example/core', imports: [] },
        { importPath: 'example/mid', imports: ['example/winonly'] },
        { importPath: 'example/winonly', imports: [] },
      ],
      ['example/cmd', 'example/core', 'example/mid', 'example/winonly'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('windows', 'amd64', [], winBase),
      ],
      head: [
        observation('linux', 'amd64', [], stdHead),
        observation('windows', 'amd64', [], winBase),
      ],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'windows', architecture: 'amd64', buildTags: [] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toBeUndefined();
    expect(result.comparisons).toEqual([
      {
        standard: { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
        comparison: { targetOS: 'windows', architecture: 'amd64', buildTags: [] },
        entryPackages: ['example/cmd'],
        status: 'complete',
        leakedDependencies: [
          {
            dependency: 'example/mid',
            witness: ['example/cmd', 'example/core', 'example/mid'],
            comparisonWitness: ['example/cmd', 'example/mid'],
          },
          {
            dependency: 'example/winonly',
            witness: ['example/cmd', 'example/core', 'example/mid', 'example/winonly'],
            comparisonWitness: ['example/cmd', 'example/mid', 'example/winonly'],
          },
        ],
      },
    ]);
  });

  it('detects leaked external dependencies as leaf nodes', () => {
    const stdBase = revision(
      [{ importPath: 'example/cmd', imports: [] }],
      ['example/cmd'],
      ['example.com/ext/special'],
    );
    const stdHead = revision(
      [{ importPath: 'example/cmd', imports: ['example.com/ext/special'] }],
      ['example/cmd'],
      ['example.com/ext/special'],
    );
    const cmpBase = revision(
      [{ importPath: 'example/cmd', imports: ['example.com/ext/special'] }],
      ['example/cmd'],
      ['example.com/ext/special'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('linux', 'amd64', ['debug'], cmpBase),
      ],
      head: [observation('linux', 'amd64', [], stdHead)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['debug'] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      status: 'complete',
      leakedDependencies: [
        {
          dependency: 'example.com/ext/special',
          witness: ['example/cmd', 'example.com/ext/special'],
          comparisonWitness: ['example/cmd', 'example.com/ext/special'],
        },
      ],
    });
  });

  it('ignores dependencies already reachable in base standard or absent from base comparison', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/already'] },
        { importPath: 'example/already', imports: [] },
        { importPath: 'example/brandnew', imports: [] },
      ],
      ['example/cmd', 'example/already', 'example/brandnew'],
    );
    const stdHead = revision(
      [
        { importPath: 'example/cmd', imports: ['example/already', 'example/brandnew'] },
        { importPath: 'example/already', imports: [] },
        { importPath: 'example/brandnew', imports: [] },
      ],
      ['example/cmd', 'example/already', 'example/brandnew'],
    );
    const cmpBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/already'] },
        { importPath: 'example/already', imports: [] },
        { importPath: 'example/brandnew', imports: [] },
      ],
      ['example/cmd', 'example/already', 'example/brandnew'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('darwin', 'arm64', [], cmpBase),
      ],
      head: [
        observation('linux', 'amd64', [], stdHead),
        observation('darwin', 'arm64', [], cmpBase),
      ],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'darwin', architecture: 'arm64', buildTags: [] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      status: 'complete',
      leakedDependencies: [],
    });
  });

  it('handles cycles and returns a stable shortest witness', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/a', 'example/b'] },
        { importPath: 'example/a', imports: ['example/cmd'] },
        { importPath: 'example/b', imports: ['example/a'] },
        { importPath: 'example/target', imports: ['example/a'] },
      ],
      ['example/cmd', 'example/a', 'example/b', 'example/target'],
    );
    const stdHead = revision(
      [
        { importPath: 'example/cmd', imports: ['example/b', 'example/a'] },
        { importPath: 'example/a', imports: ['example/cmd', 'example/target'] },
        { importPath: 'example/b', imports: ['example/c'] },
        { importPath: 'example/c', imports: ['example/target'] },
        { importPath: 'example/target', imports: ['example/a', 'example/cmd'] },
      ],
      ['example/cmd', 'example/a', 'example/b', 'example/c', 'example/target'],
    );
    const cmpBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/target'] },
        { importPath: 'example/target', imports: ['example/cmd'] },
      ],
      ['example/cmd', 'example/target'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('linux', 'amd64', ['alt'], cmpBase),
      ],
      head: [
        observation('linux', 'amd64', [], stdHead),
        observation('linux', 'amd64', ['alt'], cmpBase),
      ],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      status: 'complete',
      leakedDependencies: [
        {
          dependency: 'example/target',
          witness: ['example/cmd', 'example/a', 'example/target'],
          comparisonWitness: ['example/cmd', 'example/target'],
        },
      ],
    });
  });

  it('normalizes reordered and duplicate build tags when matching profiles', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: [] },
        { importPath: 'example/opt', imports: [] },
      ],
      ['example/cmd', 'example/opt'],
    );
    const stdHead = revision(
      [
        { importPath: 'example/cmd', imports: ['example/opt'] },
        { importPath: 'example/opt', imports: [] },
      ],
      ['example/cmd', 'example/opt'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', ['b', 'a', 'a'], stdBase),
        observation('linux', 'amd64', ['z', 'y'], stdHead),
      ],
      head: [observation('linux', 'amd64', ['a', 'b'], stdHead)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['b', 'a'] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['y', 'z', 'y'] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toEqual({
      standard: { targetOS: 'linux', architecture: 'amd64', buildTags: ['a', 'b'] },
      comparison: { targetOS: 'linux', architecture: 'amd64', buildTags: ['y', 'z'] },
      entryPackages: ['example/cmd'],
      status: 'complete',
      leakedDependencies: [
        {
          dependency: 'example/opt',
          witness: ['example/cmd', 'example/opt'],
          comparisonWitness: ['example/cmd', 'example/opt'],
        },
      ],
    });
  });

  it('still reports leakage when the comparison profile is deleted in head', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: [] },
        { importPath: 'example/legacy', imports: [] },
      ],
      ['example/cmd', 'example/legacy'],
    );
    const stdHead = revision(
      [
        { importPath: 'example/cmd', imports: ['example/legacy'] },
        { importPath: 'example/legacy', imports: [] },
      ],
      ['example/cmd', 'example/legacy'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('linux', 'amd64', ['legacy'], stdHead),
      ],
      head: [observation('linux', 'amd64', [], stdHead)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['legacy'] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      status: 'complete',
      leakedDependencies: [
        {
          dependency: 'example/legacy',
          witness: ['example/cmd', 'example/legacy'],
          comparisonWitness: ['example/cmd', 'example/legacy'],
        },
      ],
    });
  });

  it('distinguishes profiles that differ only by architecture', () => {
    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: [] },
        { importPath: 'example/neon', imports: [] },
      ],
      ['example/cmd', 'example/neon'],
    );
    const arm64Base = revision(
      [
        { importPath: 'example/cmd', imports: ['example/neon'] },
        { importPath: 'example/neon', imports: [] },
      ],
      ['example/cmd', 'example/neon'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('linux', 'arm64', [], arm64Base),
      ],
      head: [observation('linux', 'amd64', [], arm64Base)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'arm64', buildTags: [] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      standard: { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
      comparison: { targetOS: 'linux', architecture: 'arm64', buildTags: [] },
      status: 'complete',
      leakedDependencies: [
        {
          dependency: 'example/neon',
          witness: ['example/cmd', 'example/neon'],
        },
      ],
    });
  });

  it('excludes test-only edges attached to package observations', () => {
    const withTestOnly = {
      inventory: {
        complete: true,
        packages: [
          {
            importPath: 'example/cmd',
            imports: [],
            testImports: ['example/testonly'],
            xTestImports: ['example/xtestonly'],
          },
          { importPath: 'example/testonly', imports: [] },
          { importPath: 'example/xtestonly', imports: [] },
        ],
      },
      inScope: ['example/cmd', 'example/testonly', 'example/xtestonly'],
      externalDependencies: [],
    } as unknown as GoImportRevision;

    const stdBase = revision(
      [
        { importPath: 'example/cmd', imports: [] },
        { importPath: 'example/testonly', imports: [] },
        { importPath: 'example/xtestonly', imports: [] },
      ],
      ['example/cmd', 'example/testonly', 'example/xtestonly'],
    );
    const cmpBase = revision(
      [
        { importPath: 'example/cmd', imports: ['example/testonly', 'example/xtestonly'] },
        { importPath: 'example/testonly', imports: [] },
        { importPath: 'example/xtestonly', imports: [] },
      ],
      ['example/cmd', 'example/testonly', 'example/xtestonly'],
    );

    const result = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], stdBase),
        observation('linux', 'amd64', ['alt'], cmpBase),
      ],
      head: [observation('linux', 'amd64', [], withTestOnly)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });

    expect(result.comparisons[0]).toMatchObject({
      status: 'complete',
      leakedDependencies: [],
    });
  });

  it('reports inconclusive when any required package inventory is incomplete or missing', () => {
    const complete = revision([{ importPath: 'example/cmd', imports: [] }], ['example/cmd']);
    const incomplete = revision(
      [{ importPath: 'example/cmd', imports: [] }],
      ['example/cmd'],
      [],
      false,
    );
    const errored = revision(
      [{ importPath: 'example/cmd', imports: [], error: 'go listing failed' }],
      ['example/cmd'],
    );

    const incompleteResult = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], incomplete),
        observation('linux', 'amd64', ['alt'], complete),
      ],
      head: [observation('linux', 'amd64', [], complete)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(incompleteResult.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      diagnostic: 'inconclusive',
      leakedDependencies: [],
    });

    const erroredResult = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], complete),
        observation('linux', 'amd64', ['alt'], errored),
      ],
      head: [observation('linux', 'amd64', [], complete)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(erroredResult.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      diagnostic: 'inconclusive',
      leakedDependencies: [],
    });
  });

  it('reports missing-counterpart when standard or base comparison profile is absent', () => {
    const empty = revision([{ importPath: 'example/cmd', imports: [] }], ['example/cmd']);

    const missingStd = compareGoProfileDependencyLeakage({
      base: [observation('linux', 'amd64', ['alt'], empty)],
      head: [observation('linux', 'amd64', [], empty)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(missingStd.comparisons[0]).toMatchObject({
      status: 'missing-counterpart',
      diagnostic: 'missing-standard-profile',
    });

    const missingCmp = compareGoProfileDependencyLeakage({
      base: [observation('linux', 'amd64', [], empty)],
      head: [observation('linux', 'amd64', [], empty)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(missingCmp.comparisons[0]).toMatchObject({
      status: 'missing-counterpart',
      diagnostic: 'missing-comparison-profile',
    });
  });

  it('reports conflicting duplicates, same-profile pairs, and missing entry packages', () => {
    const a = revision([{ importPath: 'example/cmd', imports: [] }], ['example/cmd']);
    const b = revision(
      [
        { importPath: 'example/cmd', imports: ['example/extra'] },
        { importPath: 'example/extra', imports: [] },
      ],
      ['example/cmd', 'example/extra'],
    );

    const conflict = compareGoProfileDependencyLeakage({
      base: [
        observation('linux', 'amd64', [], a),
        observation('linux', 'amd64', [], b),
        observation('linux', 'amd64', ['alt'], a),
      ],
      head: [observation('linux', 'amd64', [], a)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(conflict.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      diagnostic: 'conflicting-duplicate',
    });

    const sameProfile = compareGoProfileDependencyLeakage({
      base: [observation('linux', 'amd64', ['a', 'b'], a)],
      head: [observation('linux', 'amd64', ['b', 'a'], a)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['a', 'b'] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['b', 'a'] },
          ['example/cmd'],
        ),
      ],
    });
    expect(sameProfile.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      diagnostic: 'same-profile',
    });

    const missingEntry = compareGoProfileDependencyLeakage({
      base: [observation('linux', 'amd64', [], a), observation('linux', 'amd64', ['alt'], a)],
      head: [observation('linux', 'amd64', [], a)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'linux', architecture: 'amd64', buildTags: ['alt'] },
          ['example/missing'],
        ),
      ],
    });
    expect(missingEntry.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      diagnostic: 'missing-entry-package',
    });
  });

  it('rejects malformed and oversized inputs without throwing', () => {
    const empty = revision([{ importPath: 'example/cmd', imports: [] }], ['example/cmd']);
    expect(
      compareGoProfileDependencyLeakage({
        base: [observation('linux', 'amd64', ['bad-tag!'], empty)],
        head: [],
        comparisons: [],
      }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      comparisons: [],
      diagnostics: ['invalid-input'],
    });

    expect(
      compareGoProfileDependencyLeakage({
        base: [observation('linux', 'amd64', [], empty)],
        head: [observation('linux', 'amd64', [], empty)],
        comparisons: [
          pair(
            { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
            { targetOS: 'windows', architecture: 'amd64', buildTags: [] },
            [],
          ),
        ],
      }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      comparisons: [],
      diagnostics: ['invalid-input'],
    });

    expect(
      compareGoProfileDependencyLeakage({
        base: Array.from({ length: 65 }, () => observation('linux', 'amd64', [], empty)),
        head: [],
        comparisons: [],
      }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      comparisons: [],
      diagnostics: ['invalid-input'],
    });
  });

  it('returns deterministic ordering for multiple comparison pairs and entry packages', () => {
    const base = revision(
      [
        { importPath: 'example/entry-a', imports: [] },
        { importPath: 'example/entry-b', imports: [] },
        { importPath: 'example/dep-1', imports: [] },
        { importPath: 'example/dep-2', imports: [] },
      ],
      ['example/entry-a', 'example/entry-b', 'example/dep-1', 'example/dep-2'],
    );
    const cmp = revision(
      [
        { importPath: 'example/entry-a', imports: ['example/dep-2'] },
        { importPath: 'example/entry-b', imports: ['example/dep-1'] },
        { importPath: 'example/dep-1', imports: [] },
        { importPath: 'example/dep-2', imports: [] },
      ],
      ['example/entry-a', 'example/entry-b', 'example/dep-1', 'example/dep-2'],
    );

    const first = compareGoProfileDependencyLeakage({
      base: [
        observation('windows', 'amd64', [], cmp),
        observation('darwin', 'arm64', [], cmp),
        observation('linux', 'amd64', [], base),
      ],
      head: [observation('linux', 'amd64', [], cmp)],
      comparisons: [
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'windows', architecture: 'amd64', buildTags: [] },
          ['example/entry-b', 'example/entry-a'],
        ),
        pair(
          { targetOS: 'linux', architecture: 'amd64', buildTags: [] },
          { targetOS: 'darwin', architecture: 'arm64', buildTags: [] },
          ['example/entry-b', 'example/entry-a'],
        ),
      ],
    });

    expect(first.comparisons.map((entry) => entry.comparison.targetOS)).toEqual([
      'darwin',
      'windows',
    ]);
    expect(first.comparisons[0]!.entryPackages).toEqual(['example/entry-a', 'example/entry-b']);
    expect(first.comparisons[0]!.leakedDependencies.map((d) => d.dependency)).toEqual([
      'example/dep-1',
      'example/dep-2',
    ]);
  });
});
