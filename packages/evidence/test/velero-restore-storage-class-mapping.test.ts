import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreStorageClassMapping,
  type VeleroRestoreStorageSnapshot,
} from '../src/velero-restore-storage-class-mapping.js';

const claim = (targetId: string, name: string, sourceName = 'fast') => ({
  targetId,
  namespace: 'apps',
  name,
  sourceStorageClass: { kind: 'explicit' as const, name: sourceName },
});

const snapshot = (
  patch: Partial<VeleroRestoreStorageSnapshot> = {},
): VeleroRestoreStorageSnapshot => ({
  requiredClaims: [claim('east', 'data')],
  mappings: [],
  targetInventories: [{ targetId: 'east', complete: true, classNames: ['fast'] }],
  ...patch,
});

const review = (baseline: VeleroRestoreStorageSnapshot, current: VeleroRestoreStorageSnapshot) =>
  reviewVeleroRestoreStorageClassMapping({ baseline, current });

describe('reviewVeleroRestoreStorageClassMapping', () => {
  it('accepts an explicit rename when its destination exists in the target inventory', () => {
    const result = review(
      snapshot(),
      snapshot({
        mappings: [{ targetId: 'east', sourceName: 'fast', destinationName: 'ssd' }],
        targetInventories: [{ targetId: 'east', complete: true, classNames: ['ssd'] }],
      }),
    );
    expect(result.assessments[0]).toMatchObject({
      baselineStatus: 'resolved',
      currentStatus: 'resolved',
      destinationStorageClassName: 'ssd',
      regression: false,
    });
  });

  it('accepts two source classes converging on one existing destination', () => {
    const result = review(
      snapshot({
        requiredClaims: [claim('east', 'one', 'fast'), claim('east', 'two', 'archive')],
        targetInventories: [{ targetId: 'east', complete: true, classNames: ['fast', 'archive'] }],
      }),
      snapshot({
        requiredClaims: [claim('east', 'one', 'fast'), claim('east', 'two', 'archive')],
        mappings: [
          { targetId: 'east', sourceName: 'fast', destinationName: 'shared' },
          { targetId: 'east', sourceName: 'archive', destinationName: 'shared' },
        ],
        targetInventories: [{ targetId: 'east', complete: true, classNames: ['shared'] }],
      }),
    );
    expect(result.assessments).toHaveLength(2);
    expect(
      result.assessments.every(
        (item) =>
          item.currentStatus === 'resolved' && item.destinationStorageClassName === 'shared',
      ),
    ).toBe(true);
  });

  it('reports a missing remapped destination as a regression when the claim source is unchanged', () => {
    const result = review(
      snapshot(),
      snapshot({
        mappings: [{ targetId: 'east', sourceName: 'fast', destinationName: 'gone' }],
        targetInventories: [{ targetId: 'east', complete: true, classNames: ['other'] }],
      }),
    );
    expect(result.assessments[0]).toMatchObject({
      sourceStorageClassName: 'fast',
      baselineDestinationStorageClassName: 'fast',
      destinationStorageClassName: 'gone',
      baselineStatus: 'resolved',
      currentStatus: 'missing',
      regression: true,
    });
  });

  it('scopes identical class names and claim names to their target', () => {
    const result = review(
      snapshot({
        requiredClaims: [claim('east', 'data'), claim('west', 'data')],
        targetInventories: [
          { targetId: 'east', complete: true, classNames: ['fast'] },
          { targetId: 'west', complete: true, classNames: ['fast'] },
        ],
      }),
      snapshot({
        requiredClaims: [claim('east', 'data'), claim('west', 'data')],
        targetInventories: [
          { targetId: 'east', complete: true, classNames: ['fast'] },
          { targetId: 'west', complete: true, classNames: [] },
        ],
      }),
    );
    expect(result.assessments.map(({ targetId, regression }) => [targetId, regression])).toEqual([
      ['east', false],
      ['west', true],
    ]);
  });

  it('keeps unresolved defaults and incomplete inventories distinct from clean results', () => {
    const defaults = snapshot({
      requiredClaims: [
        {
          targetId: 'east',
          namespace: 'apps',
          name: 'data',
          sourceStorageClass: { kind: 'default' },
        },
      ],
    });
    expect(review(defaults, defaults).assessments[0]).toMatchObject({
      baselineStatus: 'unresolved',
      currentStatus: 'unresolved',
      regression: false,
      reason: 'unresolved-source-default',
    });
    expect(
      review(
        snapshot(),
        snapshot({ targetInventories: [{ targetId: 'east', complete: false, classNames: [] }] }),
      ).assessments[0],
    ).toMatchObject({
      currentStatus: 'unknown',
      regression: false,
      reason: 'incomplete-target-inventory',
    });
  });

  it('reports conflicting mappings without choosing a destination', () => {
    const result = review(
      snapshot(),
      snapshot({
        mappings: [
          { targetId: 'east', sourceName: 'fast', destinationName: 'ssd' },
          { targetId: 'east', sourceName: 'fast', destinationName: 'nvme' },
        ],
        targetInventories: [{ targetId: 'east', complete: true, classNames: ['ssd', 'nvme'] }],
      }),
    );
    expect(result.assessments[0]).toMatchObject({
      currentStatus: 'conflict',
      regression: false,
      reason: 'mapping-conflict',
    });
    expect(result.assessments[0]).not.toHaveProperty('destinationStorageClassName');
  });

  it('is deterministic, caps evidence, and rejects duplicate claim identities', () => {
    const input = { baseline: snapshot(), current: snapshot() };
    const first = reviewVeleroRestoreStorageClassMapping(input);
    const second = reviewVeleroRestoreStorageClassMapping(input);
    expect(first).toEqual(second);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.assessments[0]?.evidenceLevel).toBe('model_inferred');
    expect(() =>
      review(
        snapshot({ requiredClaims: [claim('east', 'data'), claim('east', 'data')] }),
        snapshot(),
      ),
    ).toThrow('invalid normalized input');
  });
});
