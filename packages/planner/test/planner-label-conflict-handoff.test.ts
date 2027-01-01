import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { Readback, ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import {
  planObjectDiff,
  type ApprovedObject,
  type DiffEntry,
  type InventoryObject,
  type InventorySnapshot,
  type ObjectKey,
} from '../src/plan-object-diff.js';
import { prepareLabelConflictHandoff } from '../src/planner-label-conflict-handoff.js';
import {
  readRepositoryInventory,
  type RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';

const REPOSITORY = 'acme/widgets';

const BINDING: ReceiptBinding = {
  repository: REPOSITORY,
  session: 'planning-session-42',
  version: 3,
  digest: 'draft-digest-v3',
};

function createRecordingPorts(initialObjects: readonly InventoryObject[], initialNow = 0) {
  let now = initialNow;
  let nextCreatedId = 100;
  const objects = new Map<ObjectKey, InventoryObject>(
    initialObjects.map((object) => [object.key, { ...object }]),
  );
  const waits: number[] = [];
  const written: string[] = [];
  const readKeys: ObjectKey[] = [];
  const persistedEvidence: ReceiptEvidence[] = [];

  const clock = {
    now: () => now,
    waitUntil: vi.fn(async (deadlineMs: number) => {
      waits.push(deadlineMs);
      now = Math.max(now, deadlineMs);
    }),
  };

  const persistEvidence = vi.fn(async (event: ReceiptEvidence) => {
    persistedEvidence.push(structuredClone(event));
  });

  const write = vi.fn(async (entry: DiffEntry) => {
    written.push(`${entry.action}:${entry.key}`);
    if (entry.action === 'create') {
      nextCreatedId += 1;
      const id = `created-${nextCreatedId}`;
      objects.set(entry.key, { key: entry.key, id, digest: entry.digest });
    } else if (entry.action === 'update') {
      objects.set(entry.key, { key: entry.key, id: entry.id, digest: entry.digest });
    }
  });

  const readBack = vi.fn(async (key: ObjectKey): Promise<Readback | null> => {
    readKeys.push(key);
    const found = objects.get(key);
    return found ? { key: found.key, id: found.id, digest: found.digest } : null;
  });

  const snapshotInventory = (): InventorySnapshot => ({
    repository: REPOSITORY,
    complete: true,
    objects: Array.from(objects.values(), (object) => ({ ...object })),
  });

  return {
    ports: { clock, persistEvidence, write, readBack },
    objects,
    waits,
    written,
    readKeys,
    persistedEvidence,
    snapshotInventory,
  };
}

describe('planner label conflict handoff', () => {
  it('blocks conflicting labels with zero writes, progresses on refreshed matching inventory, and never recreates verified labels on replay', async () => {
    const approved: readonly ApprovedObject[] = [
      { key: 'label:matching', digest: 'label-match-v1' },
      { key: 'milestone:release', digest: 'milestone-v2' },
      { key: 'label:new', digest: 'label-new-v1' },
      { key: 'issue:alpha', digest: 'issue-alpha-v1' },
      { key: 'label:conflict', digest: 'label-conflict-v2' },
      { key: 'issue:beta', digest: 'issue-beta-v1' },
    ];

    const initialObjects: readonly InventoryObject[] = [
      { key: 'label:matching', digest: 'label-match-v1', id: 'label-1' },
      { key: 'label:conflict', digest: 'label-conflict-v1', id: 'label-2' },
      { key: 'label:unrelated', digest: 'unrelated-v1', id: 'label-99' },
      { key: 'milestone:release', digest: 'milestone-v1', id: 'milestone-1' },
      { key: 'issue:beta', digest: 'issue-beta-v1', id: 'issue-2' },
    ];

    const env = createRecordingPorts(initialObjects);
    const initialInventory = env.snapshotInventory();

    // Generic planObjectDiff alone would downgrade the conflicting label to an ordinary update.
    expect(planObjectDiff(REPOSITORY, approved, initialInventory)).toContainEqual({
      key: 'label:conflict',
      digest: 'label-conflict-v2',
      action: 'update',
      id: 'label-2',
    });

    // Phase 1: Handoff blocks on the conflicting label and releases no executable entries.
    const blocked = prepareLabelConflictHandoff(REPOSITORY, approved, initialInventory);
    expect(blocked).toEqual({
      status: 'unresolved',
      repository: REPOSITORY,
      labelProposals: [
        { status: 'reused', key: 'label:matching', digest: 'label-match-v1', id: 'label-1' },
        { status: 'create', key: 'label:new', digest: 'label-new-v1' },
        {
          status: 'review',
          key: 'label:conflict',
          digest: 'label-conflict-v2',
          id: 'label-2',
          existingDigest: 'label-conflict-v1',
        },
      ],
      unresolvedConflicts: [
        {
          status: 'review',
          key: 'label:conflict',
          digest: 'label-conflict-v2',
          id: 'label-2',
          existingDigest: 'label-conflict-v1',
        },
      ],
      plan: [],
    });

    if (blocked.status === 'ready') {
      await driveProjectPartialWriteReceipt({
        binding: BINDING,
        plan: blocked.plan,
        evidence: [],
        ports: env.ports,
      });
    }
    expect(env.ports.write).not.toHaveBeenCalled();
    expect(env.ports.persistEvidence).not.toHaveBeenCalled();
    expect(env.ports.readBack).not.toHaveBeenCalled();
    expect(env.ports.clock.waitUntil).not.toHaveBeenCalled();

    // Even if a caller erroneously passes blocked.plan directly to the paced driver, it rejects with zero writes.
    await expect(
      driveProjectPartialWriteReceipt({
        binding: BINDING,
        plan: blocked.plan,
        evidence: [],
        ports: env.ports,
      }),
    ).rejects.toThrow('invalid plan or evidence');
    expect(env.ports.write).not.toHaveBeenCalled();
    expect(env.ports.persistEvidence).not.toHaveBeenCalled();
    expect(env.ports.readBack).not.toHaveBeenCalled();

    // Phase 2: After the repository label matches the approved digest, a refreshed inventory permits progress.
    env.objects.set('label:conflict', {
      key: 'label:conflict',
      digest: 'label-conflict-v2',
      id: 'label-2',
    });
    const refreshedInventory = env.snapshotInventory();
    const ready = prepareLabelConflictHandoff(REPOSITORY, approved, refreshedInventory);

    expect(ready.status).toBe('ready');
    expect(ready.unresolvedConflicts).toEqual([]);
    expect(ready.labelProposals).toEqual([
      { status: 'reused', key: 'label:matching', digest: 'label-match-v1', id: 'label-1' },
      { status: 'create', key: 'label:new', digest: 'label-new-v1' },
      { status: 'reused', key: 'label:conflict', digest: 'label-conflict-v2', id: 'label-2' },
    ]);
    expect(ready.plan).toEqual([
      { key: 'label:matching', digest: 'label-match-v1', action: 'no_op', id: 'label-1' },
      { key: 'milestone:release', digest: 'milestone-v2', action: 'update', id: 'milestone-1' },
      { key: 'label:new', digest: 'label-new-v1', action: 'create' },
      { key: 'issue:alpha', digest: 'issue-alpha-v1', action: 'create' },
      { key: 'label:conflict', digest: 'label-conflict-v2', action: 'no_op', id: 'label-2' },
      { key: 'issue:beta', digest: 'issue-beta-v1', action: 'no_op', id: 'issue-2' },
    ]);
    expect(
      ready.plan.some((entry) => entry.key.startsWith('label:') && entry.action === 'update'),
    ).toBe(false);

    const firstRun = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: ready.plan,
      evidence: [],
      ports: env.ports,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 10,
    });

    expect(firstRun.stoppedBecause).toBeNull();
    expect(firstRun.receipt.firstUnresolved).toBeNull();
    expect(firstRun.receipt.counts).toEqual({ create: 2, update: 1, no_op: 3 });
    expect(firstRun.receipt.verified.map(({ key, action }) => ({ key, action }))).toEqual([
      { key: 'label:matching', action: 'no_op' },
      { key: 'milestone:release', action: 'update' },
      { key: 'label:new', action: 'create' },
      { key: 'issue:alpha', action: 'create' },
      { key: 'label:conflict', action: 'no_op' },
      { key: 'issue:beta', action: 'no_op' },
    ]);
    expect(env.written).toEqual([
      'update:milestone:release',
      'create:label:new',
      'create:issue:alpha',
    ]);
    expect(env.waits).toEqual([10, 35, 60]);
    expect(env.readKeys).toEqual([
      'label:matching',
      'milestone:release',
      'label:new',
      'issue:alpha',
      'label:conflict',
      'issue:beta',
    ]);
    expect(env.persistedEvidence).toEqual(firstRun.evidence);

    const createdLabel = firstRun.receipt.verified.find((entry) => entry.key === 'label:new')!;
    expect(createdLabel.id).toBe('created-101');

    // Phase 3a: Evidence replay through the paced driver issues no additional writes.
    const writeCountAfterFirstRun = env.ports.write.mock.calls.length;
    const readCountAfterFirstRun = env.ports.readBack.mock.calls.length;
    const evidenceReplay = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: ready.plan,
      evidence: firstRun.evidence,
      ports: env.ports,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 10,
    });
    expect(evidenceReplay.stoppedBecause).toBeNull();
    expect(evidenceReplay.receipt.firstUnresolved).toBeNull();
    expect(env.ports.write).toHaveBeenCalledTimes(writeCountAfterFirstRun);
    expect(env.ports.readBack).toHaveBeenCalledTimes(readCountAfterFirstRun);

    // Phase 3b: Fresh-inventory replay reuses the newly verified label as a no-op and never recreates it.
    const postWriteInventory = env.snapshotInventory();
    const replayedHandoff = prepareLabelConflictHandoff(REPOSITORY, approved, postWriteInventory);
    expect(replayedHandoff.status).toBe('ready');
    expect(replayedHandoff.unresolvedConflicts).toEqual([]);
    expect(replayedHandoff.labelProposals).toEqual([
      { status: 'reused', key: 'label:matching', digest: 'label-match-v1', id: 'label-1' },
      { status: 'reused', key: 'label:new', digest: 'label-new-v1', id: createdLabel.id },
      { status: 'reused', key: 'label:conflict', digest: 'label-conflict-v2', id: 'label-2' },
    ]);
    expect(replayedHandoff.plan.every((entry) => entry.action === 'no_op')).toBe(true);

    const replayRun = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: replayedHandoff.plan,
      evidence: [],
      ports: env.ports,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 10,
    });
    expect(replayRun.stoppedBecause).toBeNull();
    expect(replayRun.receipt.firstUnresolved).toBeNull();
    expect(replayRun.receipt.counts).toEqual({ create: 0, update: 0, no_op: 6 });
    expect(env.ports.write).toHaveBeenCalledTimes(writeCountAfterFirstRun);
    expect(replayRun.receipt.verified.find((entry) => entry.key === 'label:new')?.id).toBe(
      createdLabel.id,
    );
  });

  it('never recreates a verified label when resuming after an interrupted later issue write', async () => {
    const approved: readonly ApprovedObject[] = [
      { key: 'label:priority', digest: 'priority-v1' },
      { key: 'milestone:m4', digest: 'm4-v1' },
      { key: 'issue:task', digest: 'task-v1' },
    ];
    const env = createRecordingPorts([]);
    const handoff = prepareLabelConflictHandoff(REPOSITORY, approved, env.snapshotInventory());
    expect(handoff.status).toBe('ready');

    // Interrupt readback on the third entry (issue:task) after label:priority and milestone:m4 succeed.
    const defaultReadBack = env.ports.readBack.getMockImplementation()!;
    env.ports.readBack.mockImplementation(async (key: ObjectKey) => {
      if (key === 'issue:task') throw new Error('temporary readback error');
      return defaultReadBack(key);
    });

    const interrupted = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: handoff.plan,
      evidence: [],
      ports: env.ports,
      minimumWriteIntervalMs: 15,
    });

    expect(interrupted.stoppedBecause).toBe('readback_unavailable');
    expect(interrupted.receipt.verified.map(({ key }) => key)).toEqual([
      'label:priority',
      'milestone:m4',
    ]);
    expect(interrupted.receipt.pending.map(({ key }) => key)).toEqual(['issue:task']);
    expect(env.written).toEqual([
      'create:label:priority',
      'create:milestone:m4',
      'create:issue:task',
    ]);

    // Restore readback and resume from persisted evidence; neither label:priority nor issue:task is written again.
    env.ports.readBack.mockImplementation(defaultReadBack);
    const resumed = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: handoff.plan,
      evidence: interrupted.evidence,
      ports: env.ports,
      minimumWriteIntervalMs: 15,
    });

    expect(resumed.stoppedBecause).toBeNull();
    expect(resumed.receipt.firstUnresolved).toBeNull();
    expect(resumed.receipt.counts).toEqual({ create: 3, update: 0, no_op: 0 });
    expect(env.written).toEqual([
      'create:label:priority',
      'create:milestone:m4',
      'create:issue:task',
    ]);
  });

  it('reports all unresolved label conflicts in approved order and refuses post-creation label drift', () => {
    const approved: readonly ApprovedObject[] = [
      { key: 'milestone:m1', digest: 'm1-v1' },
      { key: 'label:first-conflict', digest: 'first-v2' },
      { key: 'label:fresh', digest: 'fresh-v1' },
      { key: 'issue:one', digest: 'issue-v1' },
      { key: 'label:second-conflict', digest: 'second-v2' },
    ];
    const inventory: InventorySnapshot = {
      repository: REPOSITORY,
      complete: true,
      objects: [
        { key: 'label:second-conflict', digest: 'second-v1', id: 'l-2' },
        { key: 'label:first-conflict', digest: 'first-v1', id: 'l-1' },
      ],
    };

    const result = prepareLabelConflictHandoff(REPOSITORY, approved, inventory);
    expect(result.status).toBe('unresolved');
    expect(result.plan).toEqual([]);
    expect(result.unresolvedConflicts).toEqual([
      {
        status: 'review',
        key: 'label:first-conflict',
        digest: 'first-v2',
        id: 'l-1',
        existingDigest: 'first-v1',
      },
      {
        status: 'review',
        key: 'label:second-conflict',
        digest: 'second-v2',
        id: 'l-2',
        existingDigest: 'second-v1',
      },
    ]);

    // A label that previously matched but later drifted is blocked rather than turned into an update.
    const driftedInventory: InventorySnapshot = {
      repository: REPOSITORY,
      complete: true,
      objects: [
        { key: 'label:first-conflict', digest: 'first-v2', id: 'l-1' },
        { key: 'label:fresh', digest: 'drifted-v9', id: 'l-3' },
        { key: 'label:second-conflict', digest: 'second-v2', id: 'l-2' },
      ],
    };
    const drifted = prepareLabelConflictHandoff(REPOSITORY, approved, driftedInventory);
    expect(drifted.status).toBe('unresolved');
    expect(drifted.plan).toEqual([]);
    expect(drifted.unresolvedConflicts).toEqual([
      {
        status: 'review',
        key: 'label:fresh',
        digest: 'fresh-v1',
        id: 'l-3',
        existingDigest: 'drifted-v9',
      },
    ]);
  });

  it('stops paced verification with zero writes if a matching no-op label drifts before readback', async () => {
    const approved: readonly ApprovedObject[] = [
      { key: 'label:matching', digest: 'match-v1' },
      { key: 'issue:after', digest: 'issue-v1' },
    ];
    const env = createRecordingPorts([
      { key: 'label:matching', digest: 'match-v1', id: 'label-1' },
    ]);
    const handoff = prepareLabelConflictHandoff(REPOSITORY, approved, env.snapshotInventory());
    expect(handoff.status).toBe('ready');

    // Simulate external drift on the matching label after snapshot creation but before readback.
    env.objects.set('label:matching', {
      key: 'label:matching',
      digest: 'externally-edited-v2',
      id: 'label-1',
    });

    const result = await driveProjectPartialWriteReceipt({
      binding: BINDING,
      plan: handoff.plan,
      evidence: [],
      ports: env.ports,
    });

    expect(result.stoppedBecause).toBe('readback_mismatch');
    expect(result.receipt.verified).toEqual([]);
    expect(result.receipt.remaining.map(({ key }) => key)).toEqual([
      'label:matching',
      'issue:after',
    ]);
    expect(env.ports.write).not.toHaveBeenCalled();
  });

  it('handles plans without labels and integrates with RepositoryInventorySnapshot', async () => {
    const source: RepositoryInventorySource = {
      readLabels: async () => ({
        repository: REPOSITORY,
        nodes: [{ key: 'label:existing', digest: 'lbl-v1', id: 'l-1' }],
        hasNextPage: false,
        endCursor: null,
      }),
      readIssues: async () => ({
        repository: REPOSITORY,
        nodes: [{ key: 'issue:one', digest: 'iss-v1', id: 'i-1' }],
        hasNextPage: false,
        endCursor: null,
      }),
      readMilestones: async () => ({
        repository: REPOSITORY,
        nodes: [{ key: 'milestone:m1', digest: 'ms-v1', id: 'm-1' }],
        hasNextPage: false,
        endCursor: null,
      }),
      readIssueTypes: async () => ({
        repository: REPOSITORY,
        nodes: [{ id: 'type-1', name: 'Task' }],
        hasNextPage: false,
        endCursor: null,
      }),
    };
    const repoInventory = await readRepositoryInventory(source, REPOSITORY);

    const noLabelPlan: readonly ApprovedObject[] = [
      { key: 'milestone:m1', digest: 'ms-v2' },
      { key: 'issue:one', digest: 'iss-v1' },
      { key: 'issue:two', digest: 'iss-v2' },
    ];
    const noLabelResult = prepareLabelConflictHandoff(REPOSITORY, noLabelPlan, repoInventory);
    expect(noLabelResult).toEqual({
      status: 'ready',
      repository: REPOSITORY,
      labelProposals: [],
      unresolvedConflicts: [],
      plan: [
        { key: 'milestone:m1', digest: 'ms-v2', action: 'update', id: 'm-1' },
        { key: 'issue:one', digest: 'iss-v1', action: 'no_op', id: 'i-1' },
        { key: 'issue:two', digest: 'iss-v2', action: 'create' },
      ],
    });

    const conflictingWithRepoSnapshot = prepareLabelConflictHandoff(
      REPOSITORY,
      [
        { key: 'label:existing', digest: 'lbl-v2' },
        { key: 'milestone:m1', digest: 'ms-v2' },
      ],
      repoInventory,
    );
    expect(conflictingWithRepoSnapshot.status).toBe('unresolved');
    expect(conflictingWithRepoSnapshot.plan).toEqual([]);
    expect(conflictingWithRepoSnapshot.unresolvedConflicts).toEqual([
      {
        status: 'review',
        key: 'label:existing',
        digest: 'lbl-v2',
        id: 'l-1',
        existingDigest: 'lbl-v1',
      },
    ]);
  });

  it('evaluates approved labels and the mixed diff against the exact same snapshotted inventory without mutating inputs', () => {
    const approved: ApprovedObject[] = [
      { key: 'label:guarded', digest: 'wanted-v2' },
      { key: 'issue:one', digest: 'issue-v1' },
    ];
    const approvedCopy = structuredClone(approved);

    let reads = 0;
    const flakyInventory: InventorySnapshot = {
      repository: REPOSITORY,
      complete: true,
      get objects() {
        reads += 1;
        // First read shows a conflict; a second read would falsely show a match.
        return reads === 1
          ? [{ key: 'label:guarded' as const, digest: 'old-v1', id: 'l-1' }]
          : [{ key: 'label:guarded' as const, digest: 'wanted-v2', id: 'l-1' }];
      },
    };

    const result = prepareLabelConflictHandoff(REPOSITORY, approved, flakyInventory);
    expect(reads).toBe(1);
    expect(result.status).toBe('unresolved');
    expect(result.plan).toEqual([]);
    expect(result.unresolvedConflicts).toEqual([
      {
        status: 'review',
        key: 'label:guarded',
        digest: 'wanted-v2',
        id: 'l-1',
        existingDigest: 'old-v1',
      },
    ]);
    expect(approved).toEqual(approvedCopy);
  });

  it('rejects incomplete, cross-repository, empty, sparse, malformed, and duplicate inputs', () => {
    const approved: readonly ApprovedObject[] = [
      { key: 'label:a', digest: 'a-v1' },
      { key: 'milestone:m1', digest: 'm1-v1' },
    ];
    const validInventory: InventorySnapshot = {
      repository: REPOSITORY,
      complete: true,
      objects: [{ key: 'label:unrelated', digest: 'u-v1', id: 'id-1' }],
    };

    expect(() => prepareLabelConflictHandoff('other/repo', approved, validInventory)).toThrow(
      'repository mismatch',
    );
    expect(() =>
      prepareLabelConflictHandoff('', approved, { ...validInventory, repository: '' }),
    ).toThrow('repository mismatch');
    expect(() =>
      prepareLabelConflictHandoff(REPOSITORY, approved, {
        ...validInventory,
        complete: false,
      } as never),
    ).toThrow('inventory must be complete');
    expect(() => prepareLabelConflictHandoff(REPOSITORY, [], validInventory)).toThrow('empty plan');
    expect(() =>
      prepareLabelConflictHandoff(REPOSITORY, [...approved, approved[0]!], validInventory),
    ).toThrow('duplicate approved key');
    expect(() =>
      prepareLabelConflictHandoff(REPOSITORY, approved, {
        ...validInventory,
        objects: [
          ...validInventory.objects,
          { key: 'label:unrelated', digest: 'u-v2', id: 'id-2' },
        ],
      }),
    ).toThrow('duplicate inventory key');
    expect(() =>
      prepareLabelConflictHandoff(REPOSITORY, approved, {
        ...validInventory,
        objects: [...validInventory.objects, { key: 'issue:other', digest: 'o-v1', id: 'id-1' }],
      }),
    ).toThrow('duplicate inventory identity');

    const sparseApproved = new Array<ApprovedObject>(2);
    sparseApproved[1] = approved[0]!;
    expect(() => prepareLabelConflictHandoff(REPOSITORY, sparseApproved, validInventory)).toThrow(
      'invalid approved object',
    );

    const sparseObjects = new Array<InventoryObject>(2);
    sparseObjects[1] = validInventory.objects[0]!;
    expect(() =>
      prepareLabelConflictHandoff(REPOSITORY, approved, {
        ...validInventory,
        objects: sparseObjects,
      }),
    ).toThrow('invalid inventory object');

    expect(() =>
      prepareLabelConflictHandoff(
        REPOSITORY,
        [{ key: 'label: ', digest: 'v1' }] as never,
        validInventory,
      ),
    ).toThrow('invalid approved object');
  });
});
