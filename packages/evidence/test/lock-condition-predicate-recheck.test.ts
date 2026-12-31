import { describe, expect, it } from 'vitest';
import { compareLockConditionPredicateRecheck } from '../src/lock-condition-predicate-recheck.js';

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
const wait = (id = 'wait-return') =>
  node(id, 'wait-return', {
    operation: 'condition-wait',
    conditionId: 'cv:queue',
    stateId: 'state:queue',
  });
const check = (id = 'check-ready', predicateId = 'queue-ready') =>
  node(id, 'predicate-check', { predicateId, stateId: 'state:queue' });
const use = (id = 'use-item', predicateId = 'queue-ready') =>
  node(id, 'guarded-use', { predicateId, stateId: 'state:queue' });
const snapshot = (nodes: ReturnType<typeof node>[], edges: [string, string][], complete = true) =>
  graph(nodes, edges, complete);
const compare = (before: unknown, after: unknown) =>
  compareLockConditionPredicateRecheck({ before: before as never, after: after as never });
const safeLoop = () =>
  snapshot(
    [wait(), check(), use()],
    [
      ['wait-return', 'check-ready'],
      ['check-ready', 'use-item'],
      ['use-item', 'wait-return'],
    ],
  );

describe('lock condition predicate recheck', () => {
  it('reports a newly reachable unchecked use when a loop becomes a single conditional', () => {
    const result = compare(safeLoop(), snapshot([wait(), use()], [['wait-return', 'use-item']]));
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'predicate-not-rechecked-after-wait',
          operation: 'condition-wait',
          conditionId: 'cv:queue',
          stateId: 'state:queue',
          path: ['wait-return', 'use-item'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a retained predicate loop', () => {
    expect(compare(safeLoop(), safeLoop()).diagnostics).toEqual([]);
  });

  it('reports only the unchecked guarded-use node when sibling uses share a predicate', () => {
    const before = snapshot(
      [wait(), check(), use('use-1'), use('use-2')],
      [
        ['wait-return', 'check-ready'],
        ['check-ready', 'use-1'],
        ['check-ready', 'use-2'],
      ],
    );
    const after = snapshot(
      [wait(), check(), use('use-1'), use('use-2')],
      [
        ['wait-return', 'use-1'],
        ['wait-return', 'check-ready'],
        ['check-ready', 'use-2'],
      ],
    );

    const diagnostics = compare(before, after).diagnostics;
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'predicate-not-rechecked-after-wait',
      path: ['wait-return', 'use-1'],
    });
  });

  it('reports a newly added unchecked use when another use with the same key already existed', () => {
    const before = snapshot([wait(), use('use-1')], [['wait-return', 'use-1']]);
    const after = snapshot(
      [wait(), use('use-1'), use('use-2')],
      [
        ['wait-return', 'use-1'],
        ['wait-return', 'use-2'],
      ],
    );

    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'predicate-not-rechecked-after-wait', path: ['wait-return', 'use-2'] },
    ]);
  });

  it('reports a new unchecked use when a previous use becomes checked', () => {
    const before = snapshot([wait(), use('use-1')], [['wait-return', 'use-1']]);
    const after = snapshot(
      [wait(), check(), use('use-1'), use('use-2')],
      [
        ['wait-return', 'check-ready'],
        ['check-ready', 'use-1'],
        ['wait-return', 'use-2'],
      ],
    );

    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'predicate-not-rechecked-after-wait', path: ['wait-return', 'use-2'] },
    ]);
  });

  it('matches wait sites by operation, condition, and protected state across node identity changes', () => {
    const before = safeLoop();
    const after = snapshot([wait('wait-after'), use()], [['wait-after', 'use-item']]);
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'predicate-not-rechecked-after-wait', path: ['wait-after', 'use-item'] },
    ]);
    const otherCondition = snapshot(
      [
        node('wait-after', 'wait-return', {
          operation: 'condition-wait',
          conditionId: 'cv:other',
          stateId: 'state:queue',
        }),
        use(),
      ],
      [['wait-after', 'use-item']],
    );
    expect(compare(before, otherCondition).diagnostics).toEqual([]);
  });

  it('does not report an early timeout return that cannot reach the guarded use', () => {
    const before = snapshot(
      [wait(), check(), use()],
      [
        ['wait-return', 'check-ready'],
        ['check-ready', 'use-item'],
      ],
    );
    const after = snapshot(
      [wait(), node('timeout-return', 'exit'), check(), use()],
      [
        ['wait-return', 'timeout-return'],
        ['wait-return', 'check-ready'],
        ['check-ready', 'use-item'],
      ],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('does not treat a check of another predicate as the required recheck', () => {
    const result = compare(
      safeLoop(),
      snapshot(
        [wait(), check('check-empty', 'queue-empty'), use()],
        [
          ['wait-return', 'check-empty'],
          ['check-empty', 'use-item'],
        ],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      path: ['wait-return', 'check-empty', 'use-item'],
    });
  });

  it('returns inconclusive for an incomplete branch inventory', () => {
    const result = compare(
      safeLoop(),
      snapshot([wait(), use()], [['wait-return', 'use-item']], false),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
