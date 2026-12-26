import { describe, expect, it } from 'vitest';
import {
  planObjectDiff,
  type ApprovedObject,
  type DiffEntry,
  type InventoryObject,
  type InventorySnapshot,
  type ObjectKey,
} from '../src/index.js';

const approved: readonly ApprovedObject[] = [
  { key: 'label:priority', digest: 'label-v1' },
  { key: 'milestone:release', digest: 'milestone-v1' },
  { key: 'issue:first', digest: 'issue-v2' },
  { key: 'issue:second', digest: 'issue-v1' },
  { key: 'sub_issue:first-second', digest: 'sub-v1' },
  { key: 'blocked_by:second-first', digest: 'edge-v1' },
];
const inventory: InventorySnapshot = {
  repository: 'repo-1',
  complete: true,
  objects: [
    { key: 'label:priority', digest: 'label-v1', id: '1' },
    { key: 'issue:first', digest: 'issue-v1', id: '2' },
    { key: 'issue:unrelated', digest: 'other', id: '3' },
  ],
};

describe('offline object diff', () => {
  it('classifies by key, retains IDs and preserves approved order and expected digests', () => {
    expect(planObjectDiff('repo-1', approved, inventory)).toEqual([
      { ...approved[0], action: 'no_op', id: '1' },
      { ...approved[1], action: 'create' },
      { ...approved[2], action: 'update', id: '2' },
      { ...approved[3], action: 'create' },
      { ...approved[4], action: 'create' },
      { ...approved[5], action: 'create' },
    ]);
  });

  it('converges to no-ops on a complete repeat snapshot', () => {
    const after: InventorySnapshot = {
      repository: 'repo-1',
      complete: true,
      objects: approved.map((object, index) => ({ ...object, id: `id-${index}` })),
    };
    expect(planObjectDiff('repo-1', approved, after)).toEqual(
      approved.map((object, index) => ({ ...object, action: 'no_op', id: `id-${index}` })),
    );
  });

  it('matches opaque keys containing line breaks without changing them', () => {
    const object: ApprovedObject = { key: 'blocked_by:task-a\ntask-b', digest: 'edge-v1' };
    const snapshot: InventorySnapshot = {
      repository: 'repo-1',
      complete: true,
      objects: [{ ...object, id: 'edge-1' }],
    };
    expect(planObjectDiff('repo-1', [object], snapshot)).toEqual([
      { ...object, action: 'no_op', id: 'edge-1' },
    ]);
  });

  it('distinguishes opaque keys by whitespace at either end of the suffix', () => {
    const keys: ObjectKey[] = [
      'issue:task',
      'issue: task',
      'issue:task ',
      'issue:task\n',
      'issue:\ntask',
    ];
    const plan = keys.map((key) => ({ key, digest: 'v1' }));
    const objects: InventoryObject[] = plan.map((object, index) => ({
      ...object,
      id: String(index),
    }));
    const expected: DiffEntry[] = objects.map((object) => ({ ...object, action: 'no_op' }));
    expect(planObjectDiff('repo-1', plan, { ...inventory, objects: objects.reverse() })).toEqual(
      expected,
    );
  });

  it('rejects sparse approved and inventory arrays', () => {
    const sparseApproved = new Array<ApprovedObject>(2);
    sparseApproved[1] = approved[0]!;
    expect(() => planObjectDiff('repo-1', sparseApproved, inventory)).toThrow(
      'invalid approved object',
    );

    const sparseObjects = new Array<InventorySnapshot['objects'][number]>(2);
    sparseObjects[1] = inventory.objects[0]!;
    expect(() =>
      planObjectDiff('repo-1', approved, { ...inventory, objects: sparseObjects }),
    ).toThrow('invalid inventory object');
  });

  it('compares opaque digests without trimming them', () => {
    const plan: ApprovedObject[] = [
      { key: 'issue:matching', digest: ' v1 ' },
      { key: 'issue:different', digest: ' v1 ' },
      { key: 'issue:new', digest: ' ' },
    ];
    const snapshot: InventorySnapshot = {
      repository: 'repo-1',
      complete: true,
      objects: [
        { ...plan[0]!, id: '1' },
        { key: 'issue:different', digest: 'v1', id: '2' },
      ],
    };
    expect(planObjectDiff('repo-1', plan, snapshot)).toEqual([
      { ...plan[0], action: 'no_op', id: '1' },
      { ...plan[1], action: 'update', id: '2' },
      { ...plan[2], action: 'create' },
    ]);
  });

  it('rejects incomplete and differently bound inventories without changing inputs', () => {
    const original = structuredClone(inventory);
    expect(() =>
      planObjectDiff('repo-1', approved, { ...inventory, complete: false } as never),
    ).toThrow();
    expect(() => planObjectDiff('repo-2', approved, inventory)).toThrow();
    expect(inventory).toEqual(original);
  });

  it('rejects duplicate approved keys, inventory keys and IDs, including unrelated objects', () => {
    expect(() => planObjectDiff('repo-1', [...approved, approved[0]!], inventory)).toThrow();
    expect(() =>
      planObjectDiff('repo-1', approved, {
        ...inventory,
        objects: [...inventory.objects, { ...inventory.objects[0]!, id: '4' }],
      }),
    ).toThrow();
    expect(() =>
      planObjectDiff('repo-1', approved, {
        ...inventory,
        objects: [...inventory.objects, { key: 'label:other', digest: 'other', id: '3' }],
      }),
    ).toThrow();
  });

  it('rejects empty plans, malformed keys, digests, IDs and repository bindings', () => {
    expect(() => planObjectDiff('repo-1', [], inventory)).toThrow();
    for (const key of ['issue:', 'view:x', 'no-prefix', 'issue: ']) {
      expect(() => planObjectDiff('repo-1', [{ key, digest: 'x' }] as never, inventory)).toThrow();
      expect(() =>
        planObjectDiff('repo-1', approved, {
          ...inventory,
          objects: [{ key, digest: 'x', id: 'x' }],
        } as never),
      ).toThrow();
    }
    expect(() => planObjectDiff('repo-1', [{ key: 'issue:a', digest: '' }], inventory)).toThrow();
    expect(() =>
      planObjectDiff('repo-1', approved, {
        ...inventory,
        objects: [{ key: 'issue:a', digest: '', id: 'a' }],
      }),
    ).toThrow();
    expect(() =>
      planObjectDiff('repo-1', approved, {
        ...inventory,
        objects: [{ key: 'issue:a', digest: 'a', id: ' ' }],
      }),
    ).toThrow();
    expect(() => planObjectDiff('', approved, { ...inventory, repository: '' })).toThrow();
  });
});
