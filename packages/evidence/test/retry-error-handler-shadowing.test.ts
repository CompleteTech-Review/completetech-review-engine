import { describe, expect, it } from 'vitest';
import {
  compareRetryErrorHandlerShadowing,
  RETRY_ERROR_HANDLER_SHADOWING_VERSION,
  type RetryErrorHandlerOperation,
  type RetryErrorHandlerSnapshot,
} from '../src/retry-error-handler-shadowing.js';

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
  handlers: unknown[],
  id = 'request',
): RetryErrorHandlerOperation => {
  const typedHandlers = handlers as RetryErrorHandlerOperation['handlers'];
  return {
    id,
    matchingMode: 'finite-code-set-first-match',
    complete: true,
    domain: typedHandlers.some((item) => item.default)
      ? ['A', 'B', 'C']
      : [...new Set(typedHandlers.flatMap((item) => item.codes ?? []))].sort(),
    handlers: typedHandlers,
  };
};
const snapshot = (revision: string, operations: unknown[]): RetryErrorHandlerSnapshot => ({
  repository: 'repo',
  revision,
  complete: true,
  operations: operations as RetryErrorHandlerOperation[],
});
const compare = (before: unknown, after: unknown) =>
  compareRetryErrorHandlerShadowing({ before, after } as never);
const pair = (oldHandlers: unknown[], newHandlers: unknown[], id = 'request') =>
  compare(
    snapshot('base', [operation('base', oldHandlers, id)]),
    snapshot('head', [operation('head', newHandlers, id)]),
  );

describe('offline retry error handler shadowing', () => {
  it('reports a broad handler moved earlier and its effective retry change separately from order', () => {
    const result = pair(
      [
        handler('base', 'narrow', ['A'], 'retry', 10),
        handler('base', 'broad', ['A', 'B'], 'terminal', 20),
      ],
      [
        handler('head', 'broad', ['A', 'B'], 'terminal', 20),
        handler('head', 'narrow', ['A'], 'retry', 10),
      ],
    );
    expect(result.validatorVersion).toBe(RETRY_ERROR_HANDLER_SHADOWING_VERSION);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'effective-outcome-changed',
      'handler-fully-shadowed',
    ]);
    expect(result.diagnostics[1]).toMatchObject({ handlerId: 'narrow', consumedBy: ['broad'] });
  });

  it('aggregates collective consumption by several earlier rules', () => {
    const result = pair(
      [handler('base', 'wide', ['A', 'B', 'C'], 'retry', 10)],
      [
        handler('head', 'a', ['A'], 'retry', 20),
        handler('head', 'bc', ['B', 'C'], 'retry', 30),
        handler('head', 'wide', ['A', 'B', 'C'], 'retry', 10),
      ],
    );
    expect(result.diagnostics.find((item) => item.code === 'handler-fully-shadowed')).toMatchObject(
      {
        handlerId: 'wide',
        consumedBy: ['a', 'bc'],
      },
    );
    expect(
      result.diagnostics.filter((item) => item.code === 'effective-handler-changed'),
    ).toHaveLength(3);
  });

  it('distinguishes partial shadowing when the old handler keeps a remaining code', () => {
    const result = pair(
      [
        handler('base', 'later', ['A', 'B'], 'retry', 20),
        handler('base', 'broad', ['A'], 'retry', 10),
      ],
      [
        handler('head', 'broad', ['A'], 'retry', 10),
        handler('head', 'later', ['A', 'B'], 'retry', 20),
      ],
    );
    expect(
      result.diagnostics.find((item) => item.code === 'handler-partially-shadowed'),
    ).toMatchObject({
      handlerId: 'later',
      consumedBy: ['broad'],
    });
  });

  it('does not call unchanged overlapping rules shadowed', () => {
    const result = pair(
      [handler('base', 'first', ['A', 'B']), handler('base', 'second', ['B', 'C'])],
      [handler('head', 'first', ['A', 'B']), handler('head', 'second', ['B', 'C'])],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps operations isolated and reports same handler outcome changes', () => {
    const before = snapshot('base', [
      operation('base', [handler('base', 'shared', ['A'], 'retry')], 'read'),
      operation('base', [handler('base', 'shared', ['A'], 'retry')], 'write'),
    ]);
    const after = snapshot('head', [
      operation('head', [handler('head', 'shared', ['A'], 'terminal')], 'read'),
      operation('head', [handler('head', 'shared', ['A'], 'retry')], 'write'),
    ]);
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'effective-outcome-changed',
        operationId: 'read',
        errorCode: 'A',
      }),
    ]);
  });

  it('supports a default branch in its declared first-match position', () => {
    const result = pair(
      [handler('base', 'default', undefined, 'terminal', 10, true)],
      [handler('head', 'default', undefined, 'terminal', 10, true), handler('head', 'late', ['A'])],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate handler identities and incomplete or implicit matching observations', () => {
    const validBefore = snapshot('base', [operation('base', [handler('base', 'a', ['A'])])]);
    const validAfter = snapshot('head', [operation('head', [handler('head', 'a', ['A'])])]);
    expect(() =>
      compare(
        snapshot('base', [
          operation('base', [handler('base', 'a', ['A']), handler('base', 'a', ['B'])]),
        ]),
        validAfter,
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare({ ...validBefore, complete: false }, validAfter)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          { ...operation('head', [handler('head', 'a', ['A'])]), matchingMode: undefined },
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [operation('head', [handler('head', 'a', ['A'])], 'other')]),
      ),
    ).toThrow('invalid normalized input');
  });

  it('bounds deterministic output and strips extra source properties', () => {
    const decorated = {
      ...handler('head', 'replacement', ['A'], 'retry', 21),
      source: { ...source('head', 21), snippet: 'do not expose' },
    };
    const result = pair([handler('base', 'old', ['A'])], [decorated]);
    expect(result.diagnostics).toEqual([
      {
        code: 'effective-handler-changed',
        operationId: 'request',
        errorCode: 'A',
        sources: [source('base', 10), source('head', 21)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report a later default as shadowing an earlier handler', () => {
    const result = pair(
      [
        handler('base', 'old', ['A'], 'retry', 10),
        handler('base', 'default', undefined, 'retry', 20, true),
      ],
      [
        handler('head', 'old', [], 'retry', 10),
        handler('head', 'default', undefined, 'retry', 20, true),
      ],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'effective-handler-changed',
        operationId: 'request',
        errorCode: 'A',
        sources: [source('base', 10), source('head', 20)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report a later rule as shadowing an earlier handler', () => {
    const result = pair(
      [handler('base', 'old', ['A'], 'retry', 10)],
      [handler('head', 'old', [], 'retry', 10), handler('head', 'later', ['A'], 'retry', 20)],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'effective-handler-changed',
        operationId: 'request',
        errorCode: 'A',
        sources: [source('base', 10), source('head', 20)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
