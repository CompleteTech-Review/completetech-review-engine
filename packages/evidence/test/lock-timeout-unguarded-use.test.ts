import { describe, expect, it } from 'vitest';
import { compareLockTimeoutUnguardedUse } from '../src/lock-timeout-unguarded-use.js';

const node = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  ...extra,
});
const graph = (
  nodes: ReturnType<typeof node>[],
  edges: Array<[string, string, string?]>,
  complete = true,
) => ({
  complete,
  nodes,
  edges: edges.map(([from, to, branch]) => ({ from, to, ...(branch ? { branch } : {}) })),
});
const acquire = (id = 'try-lock', lockId = 'mutex:a', operation = 'op:write') =>
  node(id, 'acquire', { lockId, operation });
const access = (id = 'write-state', requiredLocks = ['mutex:a'], operation = 'op:write') =>
  node(id, 'access', { requiredLocks, operation });
const exit = (id: string) => node(id, 'exit');
const compare = (before: unknown, after: unknown) =>
  compareLockTimeoutUnguardedUse({ before: before as never, after: after as never });
const safe = () => graph([acquire(), access()], [['try-lock', 'write-state', 'success']]);

describe('lock timeout unguarded use', () => {
  it('finds newly reachable access on timeout while keeping the success edge guarded', () => {
    const result = compare(
      safe(),
      graph(
        [acquire(), access()],
        [
          ['try-lock', 'write-state', 'success'],
          ['try-lock', 'write-state', 'timeout'],
        ],
      ),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'timeout-unguarded-use',
          operation: 'op:write',
          accessId: 'write-state',
          lockId: 'mutex:a',
          path: ['try-lock', 'write-state'],
          edgeOutcomes: ['timeout'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('tracks a successful retry separately from the original timeout', () => {
    const before = graph(
      [acquire('first'), acquire('retry'), access()],
      [
        ['first', 'retry', 'timeout'],
        ['retry', 'write-state', 'success'],
      ],
    );
    const after = graph(
      [acquire('first'), acquire('retry'), access()],
      [
        ['first', 'retry', 'timeout'],
        ['retry', 'write-state', 'success'],
        ['retry', 'write-state', 'timeout'],
      ],
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'timeout-unguarded-use', path: ['first', 'retry', 'write-state'] },
    ]);
  });

  it('does not let a different lock satisfy the access requirement', () => {
    const result = compare(
      safe(),
      graph([acquire('try-lock', 'mutex:b'), access()], [['try-lock', 'write-state', 'success']]),
    );
    expect(result.diagnostics).toMatchObject([
      { lockId: 'mutex:a', path: ['try-lock', 'write-state'] },
    ]);
  });

  it('does not report a timeout path that returns before protected access', () => {
    const before = safe();
    const after = graph(
      [acquire(), exit('timeout-return'), access()],
      [
        ['try-lock', 'timeout-return', 'timeout'],
        ['try-lock', 'write-state', 'success'],
      ],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('keeps distinct lock states through shared suffixes', () => {
    const before = graph(
      [acquire(), node('merge', 'other'), access()],
      [
        ['try-lock', 'merge', 'success'],
        ['merge', 'write-state'],
      ],
    );
    const after = graph(
      [acquire(), node('merge', 'other'), access()],
      [
        ['try-lock', 'merge', 'success'],
        ['try-lock', 'merge', 'timeout'],
        ['merge', 'write-state'],
      ],
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: ['try-lock', 'merge', 'write-state'] },
    ]);
  });

  it('requires every declared lock at a protected access', () => {
    const result = compare(
      safe(),
      graph(
        [acquire(), access('write-state', ['mutex:a', 'mutex:b'])],
        [
          ['try-lock', 'write-state', 'success'],
          ['try-lock', 'write-state', 'timeout'],
        ],
      ),
    );
    expect(
      result.diagnostics
        .filter((item) => item.code === 'timeout-unguarded-use')
        .map((item) => item.lockId),
    ).toContain('mutex:b');
  });

  it('returns inconclusive for incomplete graphs and rejects malformed graphs', () => {
    expect(
      compare(
        safe(),
        graph([acquire(), access()], [['try-lock', 'write-state', 'timeout']], false),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(() =>
      compare(safe(), graph([acquire()], [['try-lock', 'missing', 'timeout']])),
    ).toThrow();
  });

  it('is deterministic and bounds state exploration', () => {
    const input = graph(
      [acquire(), node('join', 'other'), access()],
      [
        ['try-lock', 'join', 'success'],
        ['try-lock', 'join', 'timeout'],
        ['join', 'write-state'],
      ],
    );
    expect(compare(safe(), input)).toEqual(compare(safe(), input));
    const nodes = Array.from({ length: 18 }, (_, i) =>
      acquire(`lock-${i}`, `mutex:${i}`, `op:${i}`),
    );
    nodes.push(access('write-state', ['mutex:17'], 'op:17'));
    const edges: Array<[string, string, string?]> = [];
    for (let i = 0; i < 18; i++) {
      const next = i === 17 ? 'write-state' : `lock-${i + 1}`;
      edges.push([`lock-${i}`, next, 'success'], [`lock-${i}`, next, 'timeout']);
    }
    expect(compare(safe(), graph(nodes, edges))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
