import { describe, expect, it } from 'vitest';
import {
  LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION,
  compareLockConditionSignalBeforeState,
} from '../src/lock-condition-signal-before-state.js';

const node = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  ...extra,
});
const graph = (nodes: ReturnType<typeof node>[], edges: [string, string][], complete = true) => ({
  complete,
  nodes,
  edges: edges.map(([from, to]) => ({ from, to })),
});
const signal = (
  id = 'signal-ready',
  conditionId = 'cv:queue',
  guardId = 'guard:queue',
  operation = 'enqueue',
) => node(id, 'signal', { operation, guardId, conditionId });
const unlock = (id = 'unlock-queue', guardId = 'guard:queue') => node(id, 'unlock', { guardId });
const update = (id = 'set-ready', predicateId = 'queue-ready', guardId = 'guard:queue') =>
  node(id, 'predicate-update', { guardId, predicateId });
const exit = (id = 'exit') => node(id, 'exit');
const other = (id: string) => node(id, 'other');

const compare = (before: unknown, after: unknown) =>
  compareLockConditionSignalBeforeState({ before: before as never, after: after as never });

const safeBefore = () =>
  graph(
    [update(), signal(), unlock(), exit()],
    [
      ['set-ready', 'signal-ready'],
      ['signal-ready', 'unlock-queue'],
      ['unlock-queue', 'exit'],
    ],
  );

describe('lock condition signal before state', () => {
  it('reports a newly introduced signal-unlock-update ordering with witness identities', () => {
    const after = graph(
      [signal(), unlock(), update(), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'exit'],
      ],
    );
    const result = compare(safeBefore(), after);
    expect(result).toEqual({
      validatorVersion: LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'possible-missed-wakeup-signal-before-state',
          operation: 'enqueue',
          guardId: 'guard:queue',
          conditionId: 'cv:queue',
          predicateId: 'queue-ready',
          path: ['signal-ready', 'unlock-queue', 'set-ready', 'exit'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report updates before signaling', () => {
    expect(compare(safeBefore(), safeBefore()).diagnostics).toEqual([]);
  });

  it('does not report updates after signaling but before unlocking', () => {
    const after = graph(
      [signal(), update(), unlock(), exit()],
      [
        ['signal-ready', 'set-ready'],
        ['set-ready', 'unlock-queue'],
        ['unlock-queue', 'exit'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toEqual([]);
  });

  it('does not report when a second matching notification runs after the late update', () => {
    const after = graph(
      [signal(), unlock(), update(), signal('signal-again'), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'signal-again'],
        ['signal-again', 'exit'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toEqual([]);
  });

  it('reports when only one branch after the late update notifies again', () => {
    const after = graph(
      [signal(), unlock(), update(), signal('signal-again'), other('skip-notify'), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'signal-again'],
        ['set-ready', 'skip-notify'],
        ['signal-again', 'exit'],
        ['skip-notify', 'exit'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toMatchObject([
      {
        code: 'possible-missed-wakeup-signal-before-state',
        path: ['signal-ready', 'unlock-queue', 'set-ready', 'skip-notify', 'exit'],
      },
    ]);
  });

  it('does not report a branch that bypasses the predicate update', () => {
    const after = graph(
      [signal(), unlock(), update(), signal('signal-again'), exit('early-exit'), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'early-exit'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'signal-again'],
        ['signal-again', 'exit'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toEqual([]);
  });

  it('reports when the follow-up notification targets a mismatched condition', () => {
    const after = graph(
      [signal(), unlock(), update(), signal('signal-other', 'cv:other'), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'signal-other'],
        ['signal-other', 'exit'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toMatchObject([
      {
        code: 'possible-missed-wakeup-signal-before-state',
        guardId: 'guard:queue',
        conditionId: 'cv:queue',
        predicateId: 'queue-ready',
        path: ['signal-ready', 'unlock-queue', 'set-ready', 'signal-other', 'exit'],
      },
    ]);
  });

  it('ignores unlocks and predicate updates belonging to a different guard', () => {
    const wrongUnlock = graph(
      [signal(), unlock('unlock-other', 'guard:other'), update(), exit()],
      [
        ['signal-ready', 'unlock-other'],
        ['unlock-other', 'set-ready'],
        ['set-ready', 'exit'],
      ],
    );
    const wrongUpdate = graph(
      [signal(), unlock(), update('set-other', 'queue-ready', 'guard:other'), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-other'],
        ['set-other', 'exit'],
      ],
    );
    expect(compare(safeBefore(), wrongUnlock).diagnostics).toEqual([]);
    expect(compare(safeBefore(), wrongUpdate).diagnostics).toEqual([]);
  });

  it('handles loops without notification and loops guarded by notification', () => {
    const loopingBad = graph(
      [signal(), unlock(), update(), other('retry')],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'retry'],
        ['retry', 'set-ready'],
      ],
    );
    expect(compare(safeBefore(), loopingBad).diagnostics).toMatchObject([
      {
        code: 'possible-missed-wakeup-signal-before-state',
        path: ['signal-ready', 'unlock-queue', 'set-ready', 'retry', 'set-ready'],
      },
    ]);

    const loopingNotified = graph(
      [signal(), unlock(), update(), signal('signal-loop')],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'signal-loop'],
        ['signal-loop', 'set-ready'],
      ],
    );
    expect(compare(safeBefore(), loopingNotified).diagnostics).toEqual([]);
  });

  it('ignores unreachable nodes and requires explicit transition links', () => {
    const unlinked = graph([signal(), unlock(), update(), exit()], []);
    const disconnectedUpdate = graph(
      [signal(), unlock(), update(), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'exit'],
      ],
    );
    expect(compare(safeBefore(), unlinked).diagnostics).toEqual([]);
    expect(compare(safeBefore(), disconnectedUpdate).diagnostics).toEqual([]);
  });

  it('does not re-report an ordering problem already present before', () => {
    const bad = graph(
      [signal(), unlock(), update(), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'exit'],
      ],
    );
    expect(compare(bad, bad).diagnostics).toEqual([]);
  });

  it('matches producer transitions across node renames by operation, guard, and condition', () => {
    const after = graph(
      [signal('sig-after'), unlock('rel-after'), update('upd-after'), exit('done')],
      [
        ['sig-after', 'rel-after'],
        ['rel-after', 'upd-after'],
        ['upd-after', 'done'],
      ],
    );
    expect(compare(safeBefore(), after).diagnostics).toMatchObject([
      {
        code: 'possible-missed-wakeup-signal-before-state',
        operation: 'enqueue',
        guardId: 'guard:queue',
        conditionId: 'cv:queue',
        predicateId: 'queue-ready',
        path: ['sig-after', 'rel-after', 'upd-after', 'done'],
      },
    ]);
  });

  it('returns inconclusive when either graph is incomplete', () => {
    const after = graph(
      [signal(), unlock(), update(), exit()],
      [
        ['signal-ready', 'unlock-queue'],
        ['unlock-queue', 'set-ready'],
        ['set-ready', 'exit'],
      ],
      false,
    );
    expect(compare(safeBefore(), after)).toEqual({
      validatorVersion: LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('bounds long witness paths deterministically', () => {
    const fillerNodes = Array.from({ length: 135 }, (_, idx) =>
      other(`step-${String(idx).padStart(3, '0')}`),
    );
    const edges: [string, string][] = [
      ['signal-ready', 'unlock-queue'],
      ['unlock-queue', 'set-ready'],
      ['set-ready', fillerNodes[0]!.id],
    ];
    for (let idx = 0; idx < fillerNodes.length - 1; idx++) {
      edges.push([fillerNodes[idx]!.id, fillerNodes[idx + 1]!.id]);
    }
    edges.push([fillerNodes[fillerNodes.length - 1]!.id, 'exit']);
    const after = graph([signal(), unlock(), update(), ...fillerNodes, exit()], edges);
    const result = compare(safeBefore(), after);
    expect(result.diagnostics).toHaveLength(1);
    const diag = result.diagnostics[0]!;
    expect(diag.code).toBe('possible-missed-wakeup-signal-before-state');
    if (diag.code === 'possible-missed-wakeup-signal-before-state') {
      expect(diag.path).toHaveLength(128);
      expect(diag.pathTruncated).toBe(true);
    }
  });

  it('rejects duplicate nodes and dangling edges', () => {
    expect(() => compare(safeBefore(), graph([signal(), signal()], []))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(safeBefore(), graph([signal()], [['signal-ready', 'missing']]))).toThrow(
      'invalid normalized input',
    );
  });
});
