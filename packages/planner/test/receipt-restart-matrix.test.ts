import { describe, expect, it } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import { projectPartialWriteReceipt } from '../src/partial-write-receipt.js';
import { projectPlannerPartialStatus } from '../src/planner-partial-status.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from '../src/plan-object-diff.js';

const binding: ReceiptBinding = {
  repository: 'repo',
  session: 'restart-matrix',
  version: 3,
  digest: 'approved-plan',
};

// The two links are ordered after the issues they reference.
const plan: readonly DiffEntry[] = [
  { key: 'issue:new-parent', digest: 'parent-v1', action: 'create' },
  { key: 'issue:existing-child', digest: 'child-v2', action: 'update', id: 'issue-2' },
  { key: 'label:unchanged', digest: 'label-v1', action: 'no_op', id: 'label-3' },
  { key: 'sub_issue:parent-child', digest: 'link-v1', action: 'create' },
  { key: 'blocked_by:child-parent', digest: 'block-v1', action: 'create' },
];

type BoundaryExpectation = Readonly<{
  verified: readonly ObjectKey[];
  pending: readonly ObjectKey[];
  remaining: readonly ObjectKey[];
}>;

// Independent oracle for each persisted evidence prefix, including a start with no readback.
const prefixes: readonly BoundaryExpectation[] = [
  { verified: [], pending: [], remaining: plan.map(({ key }) => key) },
  { verified: [], pending: ['issue:new-parent'], remaining: plan.slice(1).map(({ key }) => key) },
  { verified: ['issue:new-parent'], pending: [], remaining: plan.slice(1).map(({ key }) => key) },
  {
    verified: ['issue:new-parent'],
    pending: ['issue:existing-child'],
    remaining: plan.slice(2).map(({ key }) => key),
  },
  {
    verified: ['issue:new-parent', 'issue:existing-child'],
    pending: [],
    remaining: plan.slice(2).map(({ key }) => key),
  },
  {
    verified: ['issue:new-parent', 'issue:existing-child', 'label:unchanged'],
    pending: [],
    remaining: plan.slice(3).map(({ key }) => key),
  },
  {
    verified: ['issue:new-parent', 'issue:existing-child', 'label:unchanged'],
    pending: ['sub_issue:parent-child'],
    remaining: ['blocked_by:child-parent'],
  },
  {
    verified: [
      'issue:new-parent',
      'issue:existing-child',
      'label:unchanged',
      'sub_issue:parent-child',
    ],
    pending: [],
    remaining: ['blocked_by:child-parent'],
  },
  {
    verified: [
      'issue:new-parent',
      'issue:existing-child',
      'label:unchanged',
      'sub_issue:parent-child',
    ],
    pending: ['blocked_by:child-parent'],
    remaining: [],
  },
  {
    verified: plan.map(({ key }) => key),
    pending: [],
    remaining: [],
  },
];

function statusKeys(evidence: readonly ReceiptEvidence[]): BoundaryExpectation {
  const status = projectPlannerPartialStatus({ binding, plan, evidence });
  const verified = status.comment.match(/Verified: (\d+)/)?.[1];
  expect(verified).toBeDefined();
  const labels = new Map<ObjectKey, string>();
  const ordinals = new Map<string, number>();
  for (const { key } of plan) {
    const kind = key.slice(0, key.indexOf(':'));
    const ordinal = (ordinals.get(kind) ?? 0) + 1;
    ordinals.set(kind, ordinal);
    labels.set(
      key,
      `${kind.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())} ${ordinal}`,
    );
  }
  const inverse = new Map([...labels].map(([key, label]) => [label, key]));
  const section = (name: string) => {
    const body = status.comment.split(`${name} (`)[1]?.split(')\n')[1] ?? '';
    return body
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => inverse.get(line.slice(2))!)
      .filter((key) => key !== undefined);
  };
  return {
    verified: [
      ...section('Verified creations'),
      ...section('Verified updates'),
      ...section('Verified unchanged objects'),
    ].sort(
      (left, right) =>
        plan.findIndex(({ key }) => key === left) - plan.findIndex(({ key }) => key === right),
    ),
    pending: section('Awaiting reconciliation'),
    remaining: section('Not started'),
  };
}

function makeCaller(
  remote: Map<ObjectKey, { key: ObjectKey; id: string; digest: string }>,
  persisted: ReceiptEvidence[],
  crashAfter?: number,
) {
  let persistedThisRun = 0;
  let now = 0;
  const accepted: DiffEntry[] = [];
  const waits: number[] = [];
  return {
    accepted,
    waits,
    ports: {
      persistEvidence: async (event: ReceiptEvidence) => {
        persisted.push(structuredClone(event));
        persistedThisRun++;
        if (persistedThisRun === crashAfter) throw new Error('simulated process interruption');
      },
      write: async (entry: DiffEntry) => {
        accepted.push(structuredClone(entry));
        if (entry.action === 'no_op') throw new Error('no-op must not be dispatched');
        const id = entry.action === 'create' ? `created-${entry.key}` : entry.id;
        remote.set(entry.key, { key: entry.key, id, digest: entry.digest });
      },
      readBack: async (key: ObjectKey) => remote.get(key) ?? null,
      clock: {
        now: () => now,
        waitUntil: async (deadline: number) => {
          waits.push(deadline);
          now = Math.max(now, deadline);
        },
      },
    },
  };
}

describe('receipt restart boundary matrix', () => {
  it.each(prefixes.slice(1).map((_, index) => index + 1))(
    'resumes after persisted evidence boundary %i without replaying accepted writes',
    async (boundary) => {
      const remote = new Map<ObjectKey, { key: ObjectKey; id: string; digest: string }>([
        [
          'issue:existing-child',
          { key: 'issue:existing-child', id: 'issue-2', digest: 'child-v1' },
        ],
        ['label:unchanged', { key: 'label:unchanged', id: 'label-3', digest: 'label-v1' }],
      ]);
      const persisted: ReceiptEvidence[] = [];
      const firstCaller = makeCaller(remote, persisted, boundary);
      await expect(
        driveProjectPartialWriteReceipt({
          binding,
          plan,
          evidence: [],
          ports: firstCaller.ports,
          minimumWriteIntervalMs: 10,
          notBeforeMs: 5,
        }),
      ).rejects.toThrow('simulated process interruption');

      const lastEvent = persisted.at(-1);
      if (lastEvent?.type === 'begin_write') {
        const entry = plan.find(({ key }) => key === lastEvent.key)!;
        remote.set(entry.key, {
          key: entry.key,
          id: entry.action === 'create' ? `created-${entry.key}` : entry.id,
          digest: entry.digest,
        });
      }

      if (boundary < prefixes.length - 1) {
        expect(statusKeys(persisted)).toEqual(prefixes[boundary]);
      } else {
        expect(
          projectPartialWriteReceipt(binding, plan, persisted).verified.map(({ key }) => key),
        ).toEqual(plan.map(({ key }) => key));
      }
      const acceptedBeforeRestart = [...firstCaller.accepted];
      const secondCaller = makeCaller(remote, persisted);
      const resumed = await driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence: [...persisted],
        ports: secondCaller.ports,
        minimumWriteIntervalMs: 10,
        notBeforeMs: 5,
      });

      expect(resumed.receipt.firstUnresolved).toBeNull();
      expect(resumed.receipt.counts).toEqual({ create: 3, update: 1, no_op: 1 });
      expect(secondCaller.accepted.map(({ key }) => key)).not.toContain('label:unchanged');
      expect(
        new Set([...acceptedBeforeRestart, ...secondCaller.accepted].map(({ key }) => key)).size,
      ).toBe(acceptedBeforeRestart.length + secondCaller.accepted.length);
      expect(secondCaller.waits.every(Number.isSafeInteger)).toBe(true);
    },
  );

  it('stops on mismatched reconciliation without issuing later writes', async () => {
    const remote = new Map<ObjectKey, { key: ObjectKey; id: string; digest: string }>();
    const persisted: ReceiptEvidence[] = [];
    const caller = makeCaller(remote, persisted, 1);
    await expect(
      driveProjectPartialWriteReceipt({ binding, plan, evidence: [], ports: caller.ports }),
    ).rejects.toThrow('simulated process interruption');
    expect(persisted.map(({ type }) => type)).toEqual(['begin_write']);

    // Recreate the caller with durable evidence and a retained remote object that no longer matches.
    remote.set('issue:new-parent', {
      key: 'issue:new-parent',
      id: 'created-issue:new-parent',
      digest: 'remote-drift',
    });
    const restarted = makeCaller(remote, persisted);
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [...persisted],
      ports: restarted.ports,
    });
    expect(result.stoppedBecause).toBe('readback_mismatch');
    expect(result.receipt.verified).toHaveLength(0);
    expect(result.receipt.pending.map(({ key }) => key)).toEqual(['issue:new-parent']);
    expect(restarted.accepted).toEqual([]);
    expect(persisted.map(({ type }) => type)).toEqual(['begin_write', 'read_back']);
  });

  it('recovers when reconciliation readback itself was persisted as the interruption occurred', async () => {
    const remote = new Map<ObjectKey, { key: ObjectKey; id: string; digest: string }>([
      [
        'issue:new-parent',
        { key: 'issue:new-parent', id: 'created-issue:new-parent', digest: 'parent-v1' },
      ],
      ['label:unchanged', { key: 'label:unchanged', id: 'label-3', digest: 'label-v1' }],
    ]);
    const persisted: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'issue:new-parent', atMs: 5 },
    ];
    const reconcilingCaller = makeCaller(remote, persisted, 1);
    await expect(
      driveProjectPartialWriteReceipt({
        binding,
        plan,
        evidence: [...persisted.slice(0, 1)],
        ports: reconcilingCaller.ports,
      }),
    ).rejects.toThrow('simulated process interruption');
    expect(persisted.map(({ type }) => type)).toEqual(['begin_write', 'read_back']);
    const restarted = makeCaller(remote, persisted);
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [...persisted],
      ports: restarted.ports,
    });
    expect(result.receipt.verified.map(({ key }) => key)).toEqual(plan.map(({ key }) => key));
    expect(restarted.accepted.map(({ key }) => key)).toEqual([
      'issue:existing-child',
      'sub_issue:parent-child',
      'blocked_by:child-parent',
    ]);
  });
});
