import { describe, expect, it } from 'vitest';
import { compareRetryHandlerOutcomePartitions } from '../src/retry-handler-outcome-partitions.js';

const source = (revision: string, line: number) => ({
  repository: 'repo',
  revision,
  path: 'src/retry.ts',
  line,
});
const handler = (
  revision: string,
  id: string,
  codes: string[] | undefined,
  outcome: 'retry' | 'terminal' = 'retry',
  line = 10,
  isDefault = false,
) => ({
  id,
  outcome,
  ...(isDefault ? { default: true as const } : { codes }),
  source: source(revision, line),
});
const operation = (
  revision: string,
  domain: string[],
  handlers: ReturnType<typeof handler>[],
  id = 'request',
) => ({
  id,
  matchingMode: 'finite-code-set-first-match' as const,
  complete: true as const,
  domain,
  handlers,
});
const snapshot = (revision: string, operations: ReturnType<typeof operation>[]) => ({
  repository: 'repo',
  revision,
  complete: true as const,
  operations,
});
const compare = (before: unknown, after: unknown) =>
  compareRetryHandlerOutcomePartitions({ before, after } as never);
const pair = (
  beforeDomain: string[],
  beforeHandlers: ReturnType<typeof handler>[],
  afterDomain: string[],
  afterHandlers: ReturnType<typeof handler>[],
  id = 'request',
) =>
  compare(
    snapshot('base', [operation('base', beforeDomain, beforeHandlers, id)]),
    snapshot('head', [operation('head', afterDomain, afterHandlers, id)]),
  );

// Deliberately small, direct oracle: walk each revision's handlers in order per code.
function oracle(
  operationId: string,
  before: ReturnType<typeof operation>,
  after: ReturnType<typeof operation>,
) {
  const winner = (op: typeof before, code: string) =>
    op.handlers.find(
      (h) => ('default' in h && h.default === true) || ('codes' in h && h.codes?.includes(code)),
    );
  const groups = new Map<
    string,
    {
      operationId: string;
      beforeHandlerId: string;
      afterHandlerId: string;
      beforeOutcome: string;
      afterOutcome: string;
      direction: string;
      codes: string[];
    }
  >();
  for (const code of before.domain) {
    if (!after.domain.includes(code)) continue;
    const old = winner(before, code);
    const current = winner(after, code);
    if (!old || !current) continue;
    const direction =
      old.outcome === current.outcome
        ? old.id === current.id
          ? 'unchanged'
          : 'handler-changed'
        : `${old.outcome}-to-${current.outcome}`;
    const key = JSON.stringify([old.id, current.id, direction]);
    const group = groups.get(key) ?? {
      operationId,
      beforeHandlerId: old.id,
      afterHandlerId: current.id,
      beforeOutcome: old.outcome,
      afterOutcome: current.outcome,
      direction,
      codes: [],
    };
    group.codes.push(code);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, codes: group.codes.sort() }))
    .sort((a, b) =>
      JSON.stringify([
        a.operationId,
        a.beforeHandlerId,
        a.afterHandlerId,
        a.direction,
      ]).localeCompare(
        JSON.stringify([b.operationId, b.beforeHandlerId, b.afterHandlerId, b.direction]),
      ),
    );
}

describe('retry handler outcome partitions', () => {
  it('groups retained classifications by first-match handler pair and outcome direction', () => {
    const result = pair(
      ['A', 'B', 'C', 'D'],
      [
        handler('base', 'old-retry', ['A', 'B']),
        handler('base', 'old-terminal', ['C', 'D'], 'terminal'),
      ],
      ['A', 'B', 'C', 'D'],
      [
        handler('head', 'new-terminal', ['A', 'B'], 'terminal'),
        handler('head', 'new-retry', ['C', 'D']),
      ],
    );
    expect(result.partitions).toEqual([
      {
        operationId: 'request',
        beforeHandlerId: 'old-retry',
        afterHandlerId: 'new-terminal',
        beforeOutcome: 'retry',
        afterOutcome: 'terminal',
        direction: 'retry-to-terminal',
        codes: ['A', 'B'],
      },
      {
        operationId: 'request',
        beforeHandlerId: 'old-terminal',
        afterHandlerId: 'new-retry',
        beforeOutcome: 'terminal',
        afterOutcome: 'retry',
        direction: 'terminal-to-retry',
        codes: ['C', 'D'],
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('handles precedence reorder, edited winner outcome, renamed equivalent handlers, and shared codes by operation', () => {
    const before = snapshot('base', [
      operation(
        'base',
        ['A', 'B'],
        [handler('base', 'specific', ['A']), handler('base', 'fallback', ['A', 'B'], 'retry')],
        'read',
      ),
      operation('base', ['A'], [handler('base', 'stable', ['A'], 'retry')], 'write'),
    ]);
    const after = snapshot('head', [
      operation(
        'head',
        ['A', 'B'],
        [
          handler('head', 'fallback', ['A', 'B'], 'retry'),
          handler('head', 'specific', ['A'], 'terminal'),
        ],
        'read',
      ),
      operation('head', ['A'], [handler('head', 'renamed-stable', ['A'], 'retry')], 'write'),
    ]);
    expect(compare(before, after).partitions).toEqual([
      {
        operationId: 'read',
        beforeHandlerId: 'fallback',
        afterHandlerId: 'fallback',
        beforeOutcome: 'retry',
        afterOutcome: 'retry',
        direction: 'unchanged',
        codes: ['B'],
      },
      {
        operationId: 'read',
        beforeHandlerId: 'specific',
        afterHandlerId: 'fallback',
        beforeOutcome: 'retry',
        afterOutcome: 'retry',
        direction: 'handler-changed',
        codes: ['A'],
      },
      {
        operationId: 'write',
        beforeHandlerId: 'stable',
        afterHandlerId: 'renamed-stable',
        beforeOutcome: 'retry',
        afterOutcome: 'retry',
        direction: 'handler-changed',
        codes: ['A'],
      },
    ]);
  });

  it('captures a default outcome reversal and an unchanged winner whose outcome was edited', () => {
    const result = pair(
      ['A', 'B'],
      [
        handler('base', 'stable', ['B'], 'retry'),
        handler('base', 'default', undefined, 'retry', 20, true),
      ],
      ['A', 'B'],
      [
        handler('head', 'stable', ['B'], 'terminal'),
        handler('head', 'default', undefined, 'terminal', 20, true),
      ],
    );
    expect(result.partitions).toEqual([
      {
        operationId: 'request',
        beforeHandlerId: 'default',
        afterHandlerId: 'default',
        beforeOutcome: 'retry',
        afterOutcome: 'terminal',
        direction: 'retry-to-terminal',
        codes: ['A'],
      },
      {
        operationId: 'request',
        beforeHandlerId: 'stable',
        afterHandlerId: 'stable',
        beforeOutcome: 'retry',
        afterOutcome: 'terminal',
        direction: 'retry-to-terminal',
        codes: ['B'],
      },
    ]);
  });

  it('excludes added, removed, and unclassified codes and agrees with the independent oracle', () => {
    const before = operation('base', ['A', 'B', 'REMOVED'], [handler('base', 'one', ['A', 'B'])]);
    const after = operation('head', ['A', 'B', 'ADDED'], [handler('head', 'two', ['A'])]);
    const result = compare(snapshot('base', [before]), snapshot('head', [after]));
    expect(result.partitions).toEqual(oracle('request', before, after));
    expect(result.partitions.flatMap((group) => group.codes)).toEqual(['A']);
  });

  it('sorts results deterministically regardless of input order and does not mutate input', () => {
    const before = snapshot('base', [
      operation('base', ['B', 'A'], [handler('base', 'h', ['B', 'A'])]),
    ]);
    const after = snapshot('head', [
      operation('head', ['A', 'B'], [handler('head', 'h', ['A', 'B'])]),
    ]);
    const saved = structuredClone({ before, after });
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(compare(before, after).partitions[0]?.codes).toEqual(['A', 'B']);
    expect({ before, after }).toEqual(saved);
  });

  it('rejects ambiguous identities, malformed snapshots, and excessive inputs', () => {
    const validBefore = snapshot('base', [operation('base', ['A'], [handler('base', 'h', ['A'])])]);
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          operation('head', ['A'], [handler('head', 'h', ['A']), handler('head', 'h', ['A'])]),
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [operation('head', ['A'], [handler('head', 'h', ['A'])], 'other')]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [operation('head', ['A'], [handler('base', 'h', ['A'])])]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          operation(
            'head',
            Array.from({ length: 1001 }, (_, i) => `C${i}`),
            [],
          ),
        ]),
      ),
    ).toThrow('invalid normalized input');
  });
});
