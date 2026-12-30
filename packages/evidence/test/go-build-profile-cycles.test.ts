import { describe, expect, it } from 'vitest';
import {
  compareGoBuildProfileCycles,
  type GoProfileObservation,
} from '../src/go-build-profile-cycles.js';
import type { GoImportRevision } from '../src/go-import-graph.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  complete = true,
): GoImportRevision => ({ inventory: { complete, packages }, inScope, externalDependencies: [] });

const observation = (
  targetOS: string,
  architecture: string,
  buildTags: string[],
  value: GoImportRevision,
): GoProfileObservation => ({ targetOS, architecture, buildTags, revision: value });

const pair = (base: GoProfileObservation[], head: GoProfileObservation[]) =>
  compareGoBuildProfileCycles({ base, head });

describe('Go build profile import cycle comparison', () => {
  it('finds a cycle confined to one profile and retains its profile identity', () => {
    const clean = revision(
      [
        { importPath: 'example/a', imports: ['example/b'] },
        { importPath: 'example/b', imports: [] },
      ],
      ['example/a', 'example/b'],
    );
    const cyclic = revision(
      [
        { importPath: 'example/a', imports: ['example/b'] },
        { importPath: 'example/b', imports: ['example/a'] },
      ],
      ['example/a', 'example/b'],
    );
    const result = pair(
      [observation('linux', 'amd64', ['fast'], clean)],
      [observation('linux', 'amd64', ['fast'], cyclic)],
    );
    expect(result.profiles).toEqual([
      {
        profile: { targetOS: 'linux', architecture: 'amd64', buildTags: ['fast'] },
        status: 'complete',
        cycles: [
          {
            status: 'new',
            modules: ['example/a', 'example/b'],
            witness: ['example/a', 'example/b', 'example/a'],
          },
        ],
      },
    ]);
  });

  it('does not combine opposite edges from mutually exclusive profiles', () => {
    const one = revision(
      [
        { importPath: 'example/a', imports: ['example/b'] },
        { importPath: 'example/b', imports: [] },
      ],
      ['example/a', 'example/b'],
    );
    const two = revision(
      [
        { importPath: 'example/a', imports: [] },
        { importPath: 'example/b', imports: ['example/a'] },
      ],
      ['example/a', 'example/b'],
    );
    expect(
      pair(
        [observation('linux', 'amd64', ['one'], one), observation('linux', 'amd64', ['two'], one)],
        [observation('linux', 'amd64', ['one'], one), observation('linux', 'amd64', ['two'], two)],
      ).profiles.every((profile) => profile.status === 'complete' && profile.cycles?.length === 0),
    ).toBe(true);
  });

  it('pairs tag permutations after normalization and sorts output deterministically', () => {
    const empty = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    const left = [
      observation('linux', 'amd64', ['z', 'a'], empty),
      observation('darwin', 'arm64', [], empty),
    ];
    const right = [
      observation('linux', 'amd64', ['a', 'z'], empty),
      observation('darwin', 'arm64', [], empty),
    ];
    const result = pair(left, right);
    expect(result.profiles.map((entry) => entry.profile.targetOS)).toEqual(['darwin', 'linux']);
    expect(result.profiles.every((entry) => entry.status === 'complete')).toBe(true);
  });

  it('keeps a missing counterpart visible', () => {
    const empty = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    expect(pair([observation('linux', 'amd64', [], empty)], []).profiles).toMatchObject([
      { status: 'missing-counterpart', diagnostic: 'missing-counterpart' },
    ]);
  });

  it('marks duplicate conflicting observations inconclusive', () => {
    const a = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    const b = revision([{ importPath: 'example/a', imports: ['example/a'] }], ['example/a']);
    expect(
      pair(
        [observation('linux', 'amd64', [], a), observation('linux', 'amd64', [], b)],
        [observation('linux', 'amd64', [], a)],
      ).profiles,
    ).toMatchObject([{ status: 'inconclusive', diagnostic: 'conflicting-duplicate' }]);
  });

  it('preserves a valid pair beside a failed package listing', () => {
    const empty = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    const failed = revision(
      [{ importPath: 'example/a', imports: [], error: 'listing failed' }],
      ['example/a'],
    );
    const result = pair(
      [
        observation('linux', 'amd64', ['ok'], empty),
        observation('windows', 'amd64', ['bad'], failed),
      ],
      [
        observation('linux', 'amd64', ['ok'], empty),
        observation('windows', 'amd64', ['bad'], empty),
      ],
    );
    expect(result.profiles.map((profile) => profile.status)).toEqual(['complete', 'inconclusive']);
  });

  it('rejects malformed and oversized profile data without throwing', () => {
    const empty = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    expect(pair([observation('linux', 'amd64', ['bad-tag!'], empty)], [])).toMatchObject({
      diagnostics: ['invalid-input'],
    });
    expect(
      pair(
        Array.from({ length: 65 }, () => observation('linux', 'amd64', [], empty)),
        [],
      ),
    ).toMatchObject({ diagnostics: ['invalid-input'] });
  });
});
