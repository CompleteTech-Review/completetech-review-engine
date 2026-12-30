import { describe, expect, it } from 'vitest';
import { projectChangesetPackageCoverage } from '../src/changeset-package-coverage.js';

const entry = (
  packageName: string,
  entryPoint: string,
  exports: { name: string; namespace: 'type' | 'value' }[],
  unresolvedStar = false,
) => ({ packageName, entryPoint, exports, unresolvedStar });
const symbol = (name: string, namespace: 'type' | 'value') => ({ name, namespace });
const compare = (
  before: ReturnType<typeof entry>[],
  after: ReturnType<typeof entry>[],
  changesetPackages: string[],
  changesetInventoryComplete: boolean,
) =>
  projectChangesetPackageCoverage({ before, after, changesetPackages, changesetInventoryComplete });

describe('changeset package coverage', () => {
  it('retains exact scoped package, entry point and export identities for multiple removals', () => {
    expect(
      compare(
        [entry('@scope/widget', './feature', [symbol('Gone', 'value'), symbol('Lost', 'value')])],
        [entry('@scope/widget', './feature', [symbol('Lost', 'type')])],
        ['@scope/widget'],
        true,
      ).findings,
    ).toEqual([
      {
        code: 'removed-export',
        packageName: '@scope/widget',
        entryPoint: './feature',
        name: 'Gone',
        namespace: 'value',
        evidenceLevel: 'static_tool',
        changesetCoverage: 'declared',
      },
      {
        code: 'lost-value',
        packageName: '@scope/widget',
        entryPoint: './feature',
        name: 'Lost',
        namespace: 'value',
        evidenceLevel: 'static_tool',
        changesetCoverage: 'declared',
      },
    ]);
  });

  it('marks packages absent only when discovery is complete and applies one changeset to every declared package', () => {
    const before = [
      entry('alpha', '.', [symbol('Gone', 'value')]),
      entry('beta', './api', [symbol('Old', 'type')]),
      entry('other', '.', [symbol('NoEntry', 'value')]),
    ];
    const after: ReturnType<typeof entry>[] = [];
    expect(
      compare(before, after, ['alpha', 'beta'], true).findings.map(
        (f) => 'changesetCoverage' in f && f.changesetCoverage,
      ),
    ).toEqual(['declared', 'declared', 'absent']);
    expect(
      compare(before, after, ['alpha', 'beta'], false).findings.map(
        (f) => 'changesetCoverage' in f && f.changesetCoverage,
      ),
    ).toEqual(['declared', 'declared', 'unresolved']);
  });

  it('keeps unresolved-star diagnostics distinct and annotates known removals', () => {
    const result = compare(
      [entry('pkg', '.', [symbol('Gone', 'value')], true)],
      [entry('pkg', '.', [])],
      [],
      false,
    );
    expect(result.findings).toEqual([
      {
        code: 'unresolved-star',
        packageName: 'pkg',
        entryPoint: '.',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-export',
        packageName: 'pkg',
        entryPoint: '.',
        name: 'Gone',
        namespace: 'value',
        evidenceLevel: 'static_tool',
        changesetCoverage: 'unresolved',
      },
    ]);
  });

  it('is deterministic and rejects malformed or duplicate changeset package declarations', () => {
    const before = [
      entry('@scope/z', '.', [symbol('Gone', 'value')]),
      entry('a', '.', [symbol('Gone', 'value')]),
    ];
    expect(compare(before, [], ['@scope/z', 'a'], true)).toEqual(
      compare([...before].reverse(), [], ['a', '@scope/z'], true),
    );
    expect(() => compare(before, [], ['bad/name'], true)).toThrow('invalid normalized input');
    expect(() => compare(before, [], ['a', 'a'], true)).toThrow('invalid normalized input');
    expect(
      compare(before, [], ['a'], false).findings.find((finding) => finding.packageName === 'a'),
    ).toMatchObject({
      packageName: 'a',
      changesetCoverage: 'declared',
    });
  });
});
