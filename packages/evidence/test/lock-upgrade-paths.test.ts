import { describe, expect, it } from 'vitest';
import {
  compareLockUpgradePaths,
  type LockEvent,
  type LockPath,
} from '../src/lock-upgrade-paths.js';

const event = (
  siteId: string,
  order: number,
  operation: LockEvent['operation'],
  lockId = 'mutex',
  semantics: LockEvent['semantics'] = 'non-upgradable',
): LockEvent => ({
  siteId,
  order,
  lockId,
  operation,
  semantics,
  location: { file: `${siteId}.ts`, line: order + 1, column: 1 },
});
const path = (pathId: string, events: LockEvent[], complete = true): LockPath => ({
  pathId,
  complete,
  events,
});
const compare = (before: LockPath[], after: LockPath[]) =>
  compareLockUpgradePaths({
    before: { complete: true, paths: before },
    after: { complete: true, paths: after },
  });
const sequence = (includeRelease: boolean): LockEvent[] => [
  event('read', 1, 'acquire-read'),
  ...(includeRelease ? [event('release', 2, 'release-read')] : []),
  event('write', includeRelease ? 3 : 2, 'acquire-write'),
];

describe('offline lock upgrade path comparison', () => {
  it('reports a newly added read-to-write upgrade and both acquisition locations', () => {
    const result = compare(
      [path('main', [event('write', 2, 'acquire-write')])],
      [path('main', sequence(false))],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        lockId: 'mutex',
        pathId: 'main',
        readSiteId: 'read',
        writeSiteId: 'write',
        locations: [
          event('read', 1, 'acquire-read').location,
          event('write', 2, 'acquire-write').location,
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('does not report release before reacquisition or supported upgrades', () => {
    expect(compare([], [path('main', sequence(true))]).findings).toEqual([]);
    const supported = sequence(false).map((item) => ({
      ...item,
      semantics: 'upgrade-supported' as const,
    }));
    expect(compare([], [path('main', supported)]).findings).toEqual([]);
  });

  it('tracks nested read holds until each matching release', () => {
    const events = [
      event('outer', 1, 'acquire-read'),
      event('inner', 2, 'acquire-read'),
      event('release-inner', 3, 'release-read'),
      event('write', 4, 'acquire-write'),
    ];
    expect(compare([], [path('main', events)]).findings.map((item) => item.readSiteId)).toEqual([
      'outer',
    ]);
  });

  it('keeps branches and unrelated lock identities separate', () => {
    const before = [path('branch-a', [event('old-write', 1, 'acquire-write')])];
    const after = [
      path('branch-a', [
        event('read', 1, 'acquire-read', 'A'),
        event('write', 2, 'acquire-write', 'B'),
      ]),
      path('branch-b', sequence(false)),
    ];
    expect(compare(before, after).findings.map((item) => item.pathId)).toEqual(['branch-b']);
  });

  it('does not report unchanged pre-existing concerns', () => {
    expect(
      compare([path('main', sequence(false))], [path('main', sequence(false))]).findings,
    ).toEqual([]);
  });

  it('treats incomplete paths and unknown semantics as inconclusive', () => {
    const incomplete = compare([], [path('maybe', sequence(false), false)]);
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.inconclusive).toContainEqual(expect.objectContaining({ pathId: 'maybe' }));
    const unknown = sequence(false).map((item) => ({ ...item, semantics: 'unknown' as const }));
    const unknownResult = compare([], [path('main', unknown)]);
    expect(unknownResult.findings).toEqual([]);
    expect(unknownResult.inconclusive).toContainEqual(
      expect.objectContaining({ readSiteId: 'read', writeSiteId: 'write' }),
    );
  });

  it('validates event ordering and bounds traversal', () => {
    expect(() =>
      compare([], [path('main', [event('a', 1, 'acquire-read'), event('b', 1, 'acquire-write')])]),
    ).toThrow();
    expect(() =>
      compare(
        [],
        [
          path(
            'main',
            Array.from({ length: 10_001 }, (_, i) => event(`e${i}`, i, 'acquire-read')),
          ),
        ],
      ),
    ).toThrow();
  });
});
