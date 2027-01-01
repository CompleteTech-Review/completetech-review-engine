import { describe, expect, it } from 'vitest';
import {
  compareReleaseTypesConditionOrder,
  type ReleaseTypesExportNode,
} from '../src/release-types-condition-order.js';

const leaf = (targetPath: string, targetKind: 'declaration' | 'runtime') => ({
  targetPath,
  targetKind,
});
const branch = (...entries: Array<[string, ReleaseTypesExportNode]>) => ({
  branches: entries.map(([condition, node]) => ({ condition, node })),
});
const snapshot = (tree: object, overrides = {}) => ({
  complete: true,
  tree,
  source: { file: 'package.json', line: 12 },
  ...overrides,
});
const compare = (before: unknown, after: unknown, overrides = {}) =>
  compareReleaseTypesConditionOrder({
    packageName: '@ctr/example',
    subpath: './feature',
    before,
    after,
    typeConditions: ['types', 'import', 'require', 'default'],
    runtimeConditions: ['import', 'require', 'default'],
    ...overrides,
  } as never);

describe('release types condition order', () => {
  it('reports an earlier import runtime branch shadowing a prior declaration while runtime target stays fixed', () => {
    const before = snapshot(
      branch(
        ['types', leaf('./dist/feature.d.ts', 'declaration')],
        ['import', leaf('./dist/feature.js', 'runtime')],
        ['default', leaf('./dist/fallback.js', 'runtime')],
      ),
    );
    const after = snapshot(
      branch(
        ['import', leaf('./dist/feature.js', 'runtime')],
        ['types', leaf('./dist/feature.d.ts', 'declaration')],
        ['default', leaf('./dist/fallback.js', 'runtime')],
      ),
    );
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      findings: [
        {
          previousDeclaration: 'dist/feature.d.ts',
          shadowingRuntime: 'import',
          runtimeTarget: 'dist/feature.js',
          source: { file: 'package.json', line: 12 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles nested require and import conditions and honors default precedence', () => {
    const old = branch(
      [
        'require',
        branch(
          ['types', leaf('./dist/cjs.d.ts', 'declaration')],
          ['default', leaf('./dist/cjs.js', 'runtime')],
        ),
      ],
      [
        'import',
        branch(
          ['types', leaf('./dist/esm.d.ts', 'declaration')],
          ['default', leaf('./dist/esm.js', 'runtime')],
        ),
      ],
      ['default', leaf('./dist/fallback.js', 'runtime')],
    );
    const changed = branch(
      [
        'require',
        branch(
          ['node', leaf('./dist/cjs.js', 'runtime')],
          ['types', leaf('./dist/cjs.d.ts', 'declaration')],
          ['default', leaf('./dist/cjs.js', 'runtime')],
        ),
      ],
      [
        'import',
        branch(
          ['types', leaf('./dist/esm.d.ts', 'declaration')],
          ['default', leaf('./dist/esm.js', 'runtime')],
        ),
      ],
      ['default', leaf('./dist/fallback.js', 'runtime')],
    );
    expect(
      compare(snapshot(old), snapshot(changed), {
        typeConditions: ['types', 'require', 'node', 'import', 'default'],
        runtimeConditions: ['require', 'node', 'import', 'default'],
      }).findings,
    ).toHaveLength(1);
    const defaultFirst = branch(
      ['default', leaf('./dist/fallback.js', 'runtime')],
      ['types', leaf('./dist/cjs.d.ts', 'declaration')],
    );
    expect(compare(snapshot(defaultFirst), snapshot(defaultFirst)).findings).toEqual([]);
  });

  it('ignores inactive branches and stable declaration selections', () => {
    const before = snapshot(
      branch(
        ['types', leaf('./dist/a.d.ts', 'declaration')],
        ['browser', leaf('./dist/web.js', 'runtime')],
        ['import', leaf('./dist/a.js', 'runtime')],
        ['default', leaf('./dist/fallback.js', 'runtime')],
      ),
    );
    const inactiveMoved = snapshot(
      branch(
        ['browser', leaf('./dist/web.js', 'runtime')],
        ['types', leaf('./dist/a.d.ts', 'declaration')],
        ['import', leaf('./dist/a.js', 'runtime')],
        ['default', leaf('./dist/fallback.js', 'runtime')],
      ),
    );
    expect(
      compare(before, inactiveMoved, {
        typeConditions: ['types', 'import', 'default'],
        runtimeConditions: ['import', 'default'],
      }).findings,
    ).toEqual([]);
    const stable = snapshot(
      branch(
        ['types', leaf('./dist/b.d.ts', 'declaration')],
        ['import', leaf('./dist/a.js', 'runtime')],
      ),
    );
    expect(compare(stable, stable).findings).toEqual([]);
  });

  it('does not report when runtime targets differ or either tree is incomplete', () => {
    const before = snapshot(
      branch(
        ['types', leaf('./dist/a.d.ts', 'declaration')],
        ['import', leaf('./dist/a.js', 'runtime')],
      ),
    );
    const differentRuntime = snapshot(
      branch(
        ['import', leaf('./dist/b.js', 'runtime')],
        ['types', leaf('./dist/a.d.ts', 'declaration')],
      ),
    );
    expect(compare(before, differentRuntime).findings).toEqual([]);
    const incomplete = compare(before, snapshot(differentRuntime.tree, { complete: false }));
    expect(incomplete).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomplete-tree', side: 'after', evidenceLevel: 'static_tool' }],
    });
  });

  it('rejects malformed and oversized normalized trees', () => {
    expect(() =>
      compare(
        snapshot(branch(['types', leaf('../escape.d.ts', 'declaration')])),
        snapshot(branch(['types', leaf('./ok.d.ts', 'declaration')])),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot({ branches: [] }),
        snapshot(branch(['types', leaf('./ok.d.ts', 'declaration')])),
      ),
    ).toThrow();
    const tooMany = {
      branches: Array.from({ length: 2_001 }, (_, index) => ({
        condition: `condition${index}`,
        node: leaf('./ok.js', 'runtime'),
      })),
    };
    expect(() => compare(snapshot(tooMany), snapshot(tooMany))).toThrow();
    expect(() =>
      compare(
        snapshot(branch(['types', leaf('./ok.d.ts', 'declaration')])),
        snapshot(branch(['types', leaf('./ok.d.ts', 'declaration')])),
        { typeConditions: ['import'] },
      ),
    ).not.toThrow();
  });
});
