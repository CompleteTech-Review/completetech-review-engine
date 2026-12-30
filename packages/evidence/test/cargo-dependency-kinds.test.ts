import { describe, expect, it } from 'vitest';
import {
  compareCargoDependencyKinds,
  type CargoDependencyKindMetadata,
} from '../src/cargo-dependency-kinds.js';

const metadata = (
  members: string[],
  depsByNode: Record<
    string,
    { pkg: string; name?: string; dep_kinds?: CargoDependencyKindMetadata[] }[]
  >,
) => ({
  packages: [
    ...new Set([
      ...members,
      ...Object.values(depsByNode).flatMap((deps) => deps.map((dep) => dep.pkg)),
    ]),
  ].map((id) => ({ id, name: id.startsWith('same-') ? 'same' : id })),
  workspace_members: members,
  resolve: {
    nodes: Object.entries(depsByNode).map(([id, deps]) => ({ id, deps })),
  },
});

describe('Cargo dependency kind comparison', () => {
  it('reports a dev-only edge that becomes normal for the exact target and preserves package IDs', () => {
    const base = metadata(['app-id', 'same-v1'], {
      'app-id': [
        { pkg: 'same-v1', name: 'alias', dep_kinds: [{ kind: 'dev', target: 'cfg(unix)' }] },
      ],
      'same-v1': [],
    });
    const head = metadata(['app-id', 'same-v1'], {
      'app-id': [
        { pkg: 'same-v1', name: 'renamed', dep_kinds: [{ kind: null, target: 'cfg(unix)' }] },
      ],
      'same-v1': [],
    });

    expect(compareCargoDependencyKinds({ base, head })).toMatchObject({
      status: 'compared',
      complete: true,
      changes: [{ fromPackageId: 'app-id', toPackageId: 'same-v1', target: 'cfg(unix)' }],
    });
  });

  it('deduplicates reordered kinds, preserves concurrent kinds, and matches literal targets only', () => {
    const base = metadata(['app', 'same-old', 'same-new'], {
      app: [
        {
          pkg: 'same-old',
          name: 'alias-a',
          dep_kinds: [
            { kind: 'dev', target: 'cfg(unix)' },
            { kind: 'dev', target: 'cfg(unix)' },
            { kind: 'build', target: 'cfg(unix)' },
          ],
        },
        { pkg: 'same-new', dep_kinds: [{ kind: 'dev', target: 'cfg(windows)' }] },
      ],
      'same-old': [],
      'same-new': [],
    });
    const head = metadata(['app', 'same-old', 'same-new'], {
      app: [
        {
          pkg: 'same-old',
          name: 'other-alias',
          dep_kinds: [
            { kind: 'build', target: 'cfg(unix)' },
            { kind: null, target: 'cfg(unix)' },
          ],
        },
        { pkg: 'same-new', dep_kinds: [{ kind: null, target: 'cfg(unix)' }] },
      ],
      'same-old': [],
      'same-new': [],
    });

    expect(compareCargoDependencyKinds({ base, head }).changes).toEqual([]);
  });

  it('returns incomplete when dependency kinds are absent or package references are unresolved', () => {
    const completeBase = metadata(['app', 'lib'], {
      app: [{ pkg: 'lib' }, { pkg: 'missing', dep_kinds: [{ kind: 'dev', target: null }] }],
      lib: [],
    });
    const base = {
      ...completeBase,
      packages: completeBase.packages.filter(({ id }) => id !== 'missing'),
    };
    const head = metadata(['app', 'lib'], {
      app: [{ pkg: 'lib', dep_kinds: [{ kind: null, target: null }] }],
      lib: [],
    });

    expect(compareCargoDependencyKinds({ base, head })).toMatchObject({
      status: 'inconclusive',
      complete: false,
      changes: [],
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'missing_dep_kinds', side: 'base' }),
        expect.objectContaining({
          code: 'unresolved_package_ref',
          side: 'base',
          packageId: 'missing',
        }),
      ]),
    });
  });
});
