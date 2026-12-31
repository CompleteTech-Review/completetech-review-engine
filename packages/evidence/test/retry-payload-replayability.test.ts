import { describe, expect, it } from 'vitest';
import {
  compareRetryPayloadReplayability,
  RETRY_PAYLOAD_REPLAYABILITY_VERSION,
  type RetryPayloadBodyMode,
  type RetryPayloadFailurePhase,
  type RetryPayloadOutcome,
  type RetryPayloadReplayabilityOperation,
  type RetryPayloadReplayabilitySnapshot,
} from '../src/retry-payload-replayability.js';

const source = (revision: string, line: number, path = 'src/client.ts') => ({
  repository: 'repo',
  revision,
  path,
  line,
});

const route = (
  revision: string,
  errorCode: string,
  outcome: RetryPayloadOutcome,
  failurePhase: RetryPayloadFailurePhase,
  line = 10,
) => ({
  errorCode,
  outcome,
  failurePhase,
  source: source(revision, line),
});

const operation = (
  bodyMode: RetryPayloadBodyMode,
  routes: ReturnType<typeof route>[],
  id = 'upload',
): RetryPayloadReplayabilityOperation => ({
  id,
  complete: true,
  bodyMode,
  domain: [...new Set(routes.map((item) => item.errorCode))].sort(),
  routes,
});

const snapshot = (revision: string, operations: unknown[]): RetryPayloadReplayabilitySnapshot => ({
  repository: 'repo',
  revision,
  complete: true,
  operations: operations as RetryPayloadReplayabilityOperation[],
});

const compare = (before: unknown, after: unknown) =>
  compareRetryPayloadReplayability({ before, after } as never);

const pair = (
  beforeOp: RetryPayloadReplayabilityOperation,
  afterOp: RetryPayloadReplayabilityOperation,
) => compare(snapshot('base', [beforeOp]), snapshot('head', [afterOp]));

describe('offline retry payload replayability', () => {
  it('allows retries of failures occurring before body consumption on a single-use stream', () => {
    const result = pair(
      operation('single-use-stream', [
        route('base', 'ECONNREFUSED', 'terminal', 'before-body-consumption', 10),
      ]),
      operation('single-use-stream', [
        route('head', 'ECONNREFUSED', 'retry', 'before-body-consumption', 12),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: RETRY_PAYLOAD_REPLAYABILITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });
  });

  it('allows retries after body consumption when the body is buffered', () => {
    const result = pair(
      operation('buffered', [
        route('base', 'ECONNRESET', 'terminal', 'after-body-consumption', 10),
      ]),
      operation('buffered', [route('head', 'ECONNRESET', 'retry', 'after-body-consumption', 14)]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('allows retries after body consumption when a rebuild callback is declared', () => {
    const result = pair(
      operation('rebuild-callback', [
        route('base', 'ETIMEDOUT', 'terminal', 'after-body-consumption', 10),
      ]),
      operation('rebuild-callback', [
        route('head', 'ETIMEDOUT', 'retry', 'after-body-consumption', 16),
      ]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('allows retries when the operation declares no request body', () => {
    const result = pair(
      operation('none', [route('base', 'HTTP_503', 'terminal', 'after-body-consumption', 10)]),
      operation('none', [route('head', 'HTTP_503', 'retry', 'unknown', 18)]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('reports an exhausted non-rewindable stream newly retried due to body mode change', () => {
    const result = pair(
      operation('buffered', [route('base', 'HTTP_502', 'retry', 'after-body-consumption', 20)]),
      operation('single-use-stream', [
        route('head', 'HTTP_502', 'retry', 'after-body-consumption', 24),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: RETRY_PAYLOAD_REPLAYABILITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'non-replayable-retry-added',
          operationId: 'upload',
          errorCode: 'HTTP_502',
          bodyMode: 'single-use-stream',
          failurePhase: 'after-body-consumption',
          sources: [source('base', 20), source('head', 24)],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a terminal classification becoming retryable after single-use body consumption', () => {
    const result = pair(
      operation('single-use-stream', [
        route('base', 'HTTP_503', 'terminal', 'after-body-consumption', 30),
      ]),
      operation('single-use-stream', [
        route('head', 'HTTP_503', 'retry', 'after-body-consumption', 35),
      ]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'non-replayable-retry-added',
        operationId: 'upload',
        errorCode: 'HTTP_503',
        bodyMode: 'single-use-stream',
        failurePhase: 'after-body-consumption',
        sources: [source('base', 30), source('head', 35)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports inconclusive when a retried single-use stream has an unknown consumption phase', () => {
    const result = pair(
      operation('single-use-stream', [route('base', 'HTTP_504', 'terminal', 'unknown', 40)]),
      operation('single-use-stream', [route('head', 'HTTP_504', 'retry', 'unknown', 42)]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        operationId: 'upload',
        errorCode: 'HTTP_504',
        bodyMode: 'single-use-stream',
        failurePhase: 'unknown',
        sources: [source('base', 40), source('head', 42)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not re-report an unchanged non-replayable or inconclusive retry route', () => {
    const result = pair(
      operation('single-use-stream', [
        route('base', 'HTTP_502', 'retry', 'after-body-consumption', 10),
        route('base', 'HTTP_504', 'retry', 'unknown', 11),
      ]),
      operation('single-use-stream', [
        route('head', 'HTTP_502', 'retry', 'after-body-consumption', 10),
        route('head', 'HTTP_504', 'retry', 'unknown', 11),
      ]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('keeps replayability independent of idempotency and timeout metadata and strips extra fields', () => {
    const beforeOp = {
      ...operation('single-use-stream', [
        route('base', 'HTTP_503', 'terminal', 'after-body-consumption', 50),
      ]),
      routes: [
        {
          ...route('base', 'HTTP_503', 'terminal', 'after-body-consumption', 50),
          source: { ...source('base', 50), snippet: 'secret-base' },
        },
      ],
      idempotent: true,
      timeoutMs: 1000,
      payload: 'do not inspect',
    };
    const afterOp = {
      ...operation('single-use-stream', [
        route('head', 'HTTP_503', 'retry', 'after-body-consumption', 55),
      ]),
      routes: [
        {
          ...route('head', 'HTTP_503', 'retry', 'after-body-consumption', 55),
          source: { ...source('head', 55), snippet: 'secret-head' },
        },
      ],
      idempotent: true,
      timeoutMs: 5000,
      payload: 'do not inspect',
    };

    const result = compare(snapshot('base', [beforeOp]), snapshot('head', [afterOp]));
    expect(result.diagnostics).toEqual([
      {
        code: 'non-replayable-retry-added',
        operationId: 'upload',
        errorCode: 'HTTP_503',
        bodyMode: 'single-use-stream',
        failurePhase: 'after-body-consumption',
        sources: [source('base', 50), source('head', 55)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('orders diagnostics deterministically and keeps operations isolated', () => {
    const before = snapshot('base', [
      operation(
        'single-use-stream',
        [
          route('base', 'Z_ERR', 'terminal', 'after-body-consumption', 10),
          route('base', 'A_ERR', 'terminal', 'after-body-consumption', 11),
        ],
        'op_b',
      ),
      operation(
        'buffered',
        [route('base', 'M_ERR', 'terminal', 'after-body-consumption', 20)],
        'op_a',
      ),
    ]);
    const after = snapshot('head', [
      operation(
        'single-use-stream',
        [
          route('head', 'A_ERR', 'retry', 'after-body-consumption', 12),
          route('head', 'Z_ERR', 'retry', 'after-body-consumption', 13),
        ],
        'op_b',
      ),
      operation(
        'single-use-stream',
        [route('head', 'M_ERR', 'retry', 'after-body-consumption', 21)],
        'op_a',
      ),
    ]);

    const result = compare(before, after);
    expect(result.diagnostics.map((item) => `${item.operationId}:${item.errorCode}`)).toEqual([
      'op_a:M_ERR',
      'op_b:A_ERR',
      'op_b:Z_ERR',
    ]);
  });

  it('rejects malformed, incomplete, mismatched, or out-of-bounds normalized inputs', () => {
    const validOp = operation('single-use-stream', [
      route('base', 'HTTP_503', 'terminal', 'after-body-consumption', 10),
    ]);
    const validAfterOp = operation('single-use-stream', [
      route('head', 'HTTP_503', 'retry', 'after-body-consumption', 10),
    ]);
    const validBefore = snapshot('base', [validOp]);
    const validAfter = snapshot('head', [validAfterOp]);

    // Incomplete snapshot
    expect(() => compare({ ...validBefore, complete: false }, validAfter)).toThrow(
      'invalid normalized input',
    );
    // Same revision
    expect(() => compare(validBefore, snapshot('base', [validOp]))).toThrow(
      'invalid normalized input',
    );
    // Different repository
    expect(() => compare(validBefore, { ...validAfter, repository: 'other' })).toThrow(
      'invalid normalized input',
    );
    // Unsupported body mode
    expect(() =>
      compare(validBefore, snapshot('head', [{ ...validAfterOp, bodyMode: 'magic' }])),
    ).toThrow('invalid normalized input');
    // Unsupported failure phase
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          operation('single-use-stream', [
            route('head', 'HTTP_503', 'retry', 'during' as RetryPayloadFailurePhase, 10),
          ]),
        ]),
      ),
    ).toThrow('invalid normalized input');
    // Duplicate error code in routes
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          {
            ...validAfterOp,
            routes: [
              route('head', 'HTTP_503', 'retry', 'after-body-consumption', 10),
              route('head', 'HTTP_503', 'terminal', 'after-body-consumption', 11),
            ],
          },
        ]),
      ),
    ).toThrow('invalid normalized input');
    // Incomplete domain coverage
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [{ ...validAfterOp, domain: ['HTTP_503', 'HTTP_504'] }]),
      ),
    ).toThrow('invalid normalized input');
    // Path traversal in source
    expect(() =>
      compare(
        validBefore,
        snapshot('head', [
          operation('single-use-stream', [
            {
              errorCode: 'HTTP_503',
              outcome: 'retry',
              failurePhase: 'after-body-consumption',
              source: source('head', 10, '../secret.ts'),
            },
          ]),
        ]),
      ),
    ).toThrow('invalid normalized input');
    // Exceeding LIMIT (1000)
    const tooManyRoutes = Array.from({ length: 501 }, (_, index) =>
      route('base', `E_${index}`, 'retry', 'after-body-consumption', index + 1),
    );
    const tooManyAfterRoutes = Array.from({ length: 501 }, (_, index) =>
      route('head', `E_${index}`, 'retry', 'after-body-consumption', index + 1),
    );
    expect(() =>
      compare(
        snapshot('base', [operation('single-use-stream', tooManyRoutes)]),
        snapshot('head', [operation('single-use-stream', tooManyAfterRoutes)]),
      ),
    ).toThrow('invalid normalized input');
  });
});
