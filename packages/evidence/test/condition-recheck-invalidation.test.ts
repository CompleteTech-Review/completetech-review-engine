import { describe, expect, it } from 'vitest';
import { compareConditionRecheckInvalidation } from '../src/condition-recheck-invalidation.js';

const node = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  ...extra,
});
const wait = node('wait', 'wait-return', {
  operation: 'cv.wait',
  conditionId: 'cv:items',
  stateId: 'state:items',
});
const check = (id = 'check', predicateId = 'items-ready') =>
  node(id, 'predicate-check', { stateId: 'state:items', predicateId });
const invalidate = (id = 'mutate') =>
  node(id, 'invalidate-state', { stateId: 'state:items', operation: 'queue.remove' });
const use = (id = 'use', predicateId = 'items-ready') =>
  node(id, 'guarded-use', { stateId: 'state:items', predicateId });
const graph = (nodes: object[], edges: [string, string][], complete = true) => ({
  complete,
  nodes,
  edges: edges.map(([from, to]) => ({ from, to })),
});
const compare = (before: unknown, after: unknown) =>
  compareConditionRecheckInvalidation({ before: before as never, after: after as never });
const safe = () =>
  graph(
    [wait, check(), use()],
    [
      ['wait', 'check'],
      ['check', 'use'],
    ],
  );

describe('condition recheck invalidation', () => {
  it('reports only the diamond branch where the matching check is invalidated before use', () => {
    const after = graph(
      [wait, check(), invalidate(), node('irrelevant', 'other'), use()],
      [
        ['wait', 'check'],
        ['check', 'irrelevant'],
        ['irrelevant', 'use'],
        ['check', 'mutate'],
        ['mutate', 'use'],
      ],
    );
    expect(compare(safe(), after).diagnostics).toMatchObject([
      {
        code: 'predicate-recheck-invalidated-before-use',
        invalidationOperation: 'queue.remove',
        path: ['wait', 'check', 'mutate', 'use'],
      },
    ]);
  });

  it('ignores irrelevant state writes and checks for a different predicate', () => {
    const other = node('other-write', 'invalidate-state', {
      stateId: 'state:elsewhere',
      operation: 'unrelated.write',
    });
    const after = graph(
      [wait, check(), other, check('wrong-check', 'items-empty'), use()],
      [
        ['wait', 'check'],
        ['check', 'other-write'],
        ['other-write', 'wrong-check'],
        ['wrong-check', 'use'],
      ],
    );
    expect(compare(safe(), after).diagnostics).toEqual([]);
  });

  it('restores validity on a repeated matching check and handles cycles deterministically', () => {
    const after = graph(
      [wait, check(), invalidate(), check('check-again'), use()],
      [
        ['wait', 'check'],
        ['check', 'mutate'],
        ['mutate', 'check-again'],
        ['check-again', 'use'],
        ['use', 'wait'],
      ],
    );
    expect(compare(safe(), after).diagnostics).toEqual([]);
    const bad = graph(
      [wait, check(), invalidate(), check('check-again'), invalidate('mutate-again'), use()],
      [
        ['wait', 'check'],
        ['check', 'mutate'],
        ['mutate', 'check-again'],
        ['check-again', 'mutate-again'],
        ['mutate-again', 'use'],
        ['use', 'wait'],
      ],
    );
    expect(compare(safe(), bad).diagnostics[0]).toMatchObject({
      path: ['wait', 'check', 'mutate', 'check-again', 'mutate-again', 'use'],
    });
  });

  it('does not report a path that never rechecked the predicate', () => {
    const after = graph(
      [wait, invalidate(), use()],
      [
        ['wait', 'mutate'],
        ['mutate', 'use'],
      ],
    );
    expect(compare(safe(), after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for incomplete edges and rejects ambiguous node identities', () => {
    expect(
      compare(
        safe(),
        graph(
          [wait, check(), invalidate(), use()],
          [
            ['wait', 'check'],
            ['check', 'mutate'],
            ['mutate', 'use'],
          ],
          false,
        ),
      ),
    ).toMatchObject({ status: 'inconclusive' });
    expect(() => compare(safe(), graph([wait, wait], []))).toThrow('invalid normalized input');
  });
});
