import { describe, expect, it } from 'vitest';
import {
  LOCK_CONDITION_GUARD_IDENTITY_VERSION,
  compareLockConditionGuardIdentity,
} from '../src/lock-condition-guard-identity.js';

const node = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  ...extra,
});
const graph = (
  entryId: string,
  nodes: ReturnType<typeof node>[],
  edges: [string, string][],
  complete = true,
) => ({
  complete,
  entryId,
  nodes,
  edges: edges.map(([from, to]) => ({ from, to })),
});
const entry = (id = 'entry') => node(id, 'entry');
const acquire = (id: string, lockId: string, aliasKnown = true) =>
  node(id, 'lock-acquire', { lockId, aliasKnown });
const release = (id: string, lockId: string, aliasKnown = true) =>
  node(id, 'lock-release', { lockId, aliasKnown });
const wait = (
  id: string,
  conditionId = 'cv:queue',
  guardLockId = 'lock:queue',
  guardAliasKnown = true,
  operation = 'condition-wait',
) => node(id, 'condition-wait', { operation, conditionId, guardLockId, guardAliasKnown });
const other = (id: string) => node(id, 'other');
const compare = (before: unknown, after: unknown) =>
  compareLockConditionGuardIdentity({ before: before as never, after: after as never });

const safeGuard = (conditionId = 'cv:queue', guardLockId = 'lock:queue') =>
  graph(
    'entry',
    [entry(), acquire('acq-guard', guardLockId), wait('wait-cv', conditionId, guardLockId)],
    [
      ['entry', 'acq-guard'],
      ['acq-guard', 'wait-cv'],
    ],
  );

describe('lock condition guard identity', () => {
  it('supports two conditions sharing one guard lock', () => {
    const before = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        wait('wait-not-empty', 'cv:not-empty', 'lock:queue'),
        wait('wait-not-full', 'cv:not-full', 'lock:queue'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'wait-not-empty'],
        ['acq-q', 'wait-not-full'],
      ],
    );
    expect(compare(before, before)).toEqual({
      validatorVersion: LOCK_CONDITION_GUARD_IDENTITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const after = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        release('rel-q', 'lock:queue'),
        wait('wait-not-empty', 'cv:not-empty', 'lock:queue'),
        wait('wait-not-full', 'cv:not-full', 'lock:queue'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'wait-not-empty'],
        ['acq-q', 'rel-q'],
        ['rel-q', 'wait-not-full'],
      ],
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: LOCK_CONDITION_GUARD_IDENTITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'condition-wait-guard-mismatch',
          operation: 'condition-wait',
          conditionId: 'cv:not-full',
          guardLockId: 'lock:queue',
          heldLockIds: [],
          path: ['entry', 'acq-q', 'rel-q', 'wait-not-full'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports a mismatch when only an unrelated lock is held', () => {
    const before = safeGuard();
    const after = graph(
      'entry',
      [entry(), acquire('acq-other', 'lock:other'), wait('wait-cv')],
      [
        ['entry', 'acq-other'],
        ['acq-other', 'wait-cv'],
      ],
    );

    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'condition-wait-guard-mismatch',
          operation: 'condition-wait',
          conditionId: 'cv:queue',
          guardLockId: 'lock:queue',
          heldLockIds: ['lock:other'],
          path: ['entry', 'acq-other', 'wait-cv'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports a mismatch when the guard is released on only one branch', () => {
    const before = safeGuard();
    const after = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        other('branch-keep'),
        release('branch-release', 'lock:queue'),
        wait('wait-cv'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'branch-keep'],
        ['acq-q', 'branch-release'],
        ['branch-keep', 'wait-cv'],
        ['branch-release', 'wait-cv'],
      ],
    );

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'condition-wait-guard-mismatch',
        operation: 'condition-wait',
        conditionId: 'cv:queue',
        guardLockId: 'lock:queue',
        heldLockIds: [],
        path: ['entry', 'acq-q', 'branch-release', 'wait-cv'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a guard that is released and correctly reacquired before wait', () => {
    const before = safeGuard();
    const after = graph(
      'entry',
      [
        entry(),
        acquire('acq-1', 'lock:queue'),
        release('rel-1', 'lock:queue'),
        acquire('acq-2', 'lock:queue'),
        wait('wait-cv'),
      ],
      [
        ['entry', 'acq-1'],
        ['acq-1', 'rel-1'],
        ['rel-1', 'acq-2'],
        ['acq-2', 'wait-cv'],
      ],
    );

    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('handles safe loops and detects mismatches introduced by a loop release', () => {
    const safeLoop = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        other('loop-head'),
        wait('wait-cv'),
        other('loop-body'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'loop-head'],
        ['loop-head', 'wait-cv'],
        ['wait-cv', 'loop-body'],
        ['loop-body', 'loop-head'],
      ],
    );
    expect(compare(safeLoop, safeLoop).diagnostics).toEqual([]);

    const releasingLoop = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        other('loop-head'),
        wait('wait-cv'),
        release('loop-release', 'lock:queue'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'loop-head'],
        ['loop-head', 'wait-cv'],
        ['wait-cv', 'loop-release'],
        ['loop-release', 'loop-head'],
      ],
    );
    expect(compare(safeLoop, releasingLoop)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'condition-wait-guard-mismatch',
          conditionId: 'cv:queue',
          guardLockId: 'lock:queue',
          heldLockIds: [],
          path: ['entry', 'acq-q', 'loop-head', 'wait-cv', 'loop-release', 'loop-head', 'wait-cv'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('preserves uncertainty for unknown lock aliases on acquire, release, and guard', () => {
    const before = safeGuard();

    const unknownAcquire = graph(
      'entry',
      [entry(), acquire('acq-unknown', 'alias:1', false), wait('wait-cv')],
      [
        ['entry', 'acq-unknown'],
        ['acq-unknown', 'wait-cv'],
      ],
    );
    expect(compare(before, unknownAcquire)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-lock-alias',
          operation: 'condition-wait',
          conditionId: 'cv:queue',
          waitId: 'wait-cv',
          path: ['entry', 'acq-unknown', 'wait-cv'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const unknownRelease = graph(
      'entry',
      [
        entry(),
        acquire('acq-q', 'lock:queue'),
        release('rel-unknown', 'alias:2', false),
        wait('wait-cv'),
      ],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'rel-unknown'],
        ['rel-unknown', 'wait-cv'],
      ],
    );
    expect(compare(before, unknownRelease)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-lock-alias',
          path: ['entry', 'acq-q', 'rel-unknown', 'wait-cv'],
        },
      ],
    });

    const unknownGuard = graph(
      'entry',
      [entry(), acquire('acq-q', 'lock:queue'), wait('wait-cv', 'cv:queue', 'alias:cv', false)],
      [
        ['entry', 'acq-q'],
        ['acq-q', 'wait-cv'],
      ],
    );
    expect(compare(before, unknownGuard)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-lock-alias',
          waitId: 'wait-cv',
        },
      ],
    });
  });

  it('returns inconclusive when either graph is marked incomplete', () => {
    const result = compare(
      safeGuard(),
      graph('entry', [entry(), wait('wait-cv')], [['entry', 'wait-cv']], false),
    );
    expect(result).toEqual({
      validatorVersion: LOCK_CONDITION_GUARD_IDENTITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-graph',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('rejects malformed graphs, dangling edges, and missing entry nodes', () => {
    expect(() =>
      compare(safeGuard(), graph('missing', [entry(), wait('wait-cv')], [['entry', 'wait-cv']])),
    ).toThrow('invalid normalized input');
    expect(() => compare(safeGuard(), graph('entry', [entry()], [['entry', 'dangling']]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(safeGuard(), graph('entry', [entry(), entry()], []))).toThrow(
      'invalid normalized input',
    );
  });

  it('produces deterministic witness paths independent of edge insertion order', () => {
    const before = safeGuard();
    const afterA = graph(
      'entry',
      [entry(), other('branch-b'), other('branch-a'), wait('wait-cv')],
      [
        ['entry', 'branch-b'],
        ['entry', 'branch-a'],
        ['branch-b', 'wait-cv'],
        ['branch-a', 'wait-cv'],
      ],
    );
    const afterB = graph(
      'entry',
      [entry(), other('branch-a'), other('branch-b'), wait('wait-cv')],
      [
        ['entry', 'branch-a'],
        ['entry', 'branch-b'],
        ['branch-a', 'wait-cv'],
        ['branch-b', 'wait-cv'],
      ],
    );
    expect(compare(before, afterA)).toEqual(compare(before, afterB));
    expect(compare(before, afterA).diagnostics[0]).toMatchObject({
      path: ['entry', 'branch-a', 'wait-cv'],
    });
  });
});
