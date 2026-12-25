import { afterEach, describe, expect, it, vi } from 'vitest';
import { Connection, defaultPayloadConverter, type Client } from '@temporalio/client';
import { WorkflowNotFoundError } from '@temporalio/common';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import {
  createSdkTemporalHandoffPort,
  createTemporalHandoffClient,
  openTemporalHandoff,
  TemporalHandoffError,
  type TemporalExecutionProof,
  type TemporalHandoffPort,
} from '../src/temporal-handoff.js';

const NOW = Date.parse('2026-11-13T14:00:00.000Z');
const RUN = '77777777-7777-4777-8777-777777777777';
function handoff(overrides: Partial<WorkflowHandoff> = {}): WorkflowHandoff {
  const base = {
    referenceId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    runId: '33333333-3333-4333-8333-333333333333',
    snapshotId: '44444444-4444-4444-8444-444444444444',
    headSha: 'a'.repeat(40),
    contentHash: 'b'.repeat(64),
    repository: 'owned/repository',
    pullNumber: 7,
    workflowId: 'ctr-queued-review-v1-33333333-3333-4333-8333-333333333333',
    namespace: 'ctr-reference',
    orchestratorQueue: 'reference-orchestration-v1',
    agentQueue: 'reference-agents-v1',
    state: 'starting' as const,
    attemptedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
  const value = {
    ...base,
    inputDigest: overrides.inputDigest ?? workflowHandoffDigest(workflowHandoffInput(base)),
  };
  if (value.state === 'prepared' || value.state === 'cancelled')
    Reflect.deleteProperty(value, 'attemptedAt');
  return value;
}
function proof(value = handoff()): TemporalExecutionProof {
  return {
    workflowId: value.workflowId,
    runId: RUN,
    type: 'queuedReviewWorkflowV1',
    taskQueue: value.orchestratorQueue,
    inputDigest: value.inputDigest,
    memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: value.inputDigest },
  };
}
function fixture() {
  const value = handoff();
  const port = {
    namespace: value.namespace,
    retentionSeconds: vi.fn(async () => 86_400),
    describe: vi
      .fn<TemporalHandoffPort['describe']>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(proof(value)),
    start: vi.fn<TemporalHandoffPort['start']>().mockResolvedValue(RUN),
    cancel: vi.fn(
      async (
        _workflowId: string,
        _runId: string,
        _scope: { signal: AbortSignal; deadline: number },
      ) => {},
    ),
    close: vi.fn(async () => {}),
  };
  const client = createTemporalHandoffClient(port, { now: () => NOW });
  return { value, port, client };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('deterministic handoff through fake Temporal protocol ports', () => {
  it('describes, verifies retention, starts with canonical bounded input, then verifies actual run identity', async () => {
    const { client, port, value } = fixture();
    expect(await client.ensureStarted(value)).toEqual({ temporalRunId: RUN });
    expect(port.describe.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [value.workflowId, undefined],
      [value.workflowId, RUN],
    ]);
    const [request, scope] = port.start.mock.calls[0]!;
    expect(request).toEqual({
      workflowId: value.workflowId,
      taskQueue: value.orchestratorQueue,
      input: workflowHandoffInput(value),
      memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: value.inputDigest },
    });
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(request.input)).toBe(true);
    expect(scope.deadline).toBe(NOW + 10_000);
    expect(scope.signal).toBeInstanceOf(AbortSignal);
    await client.close();
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('reconciles a lost accepted start response instead of interpreting transport failure as nonacceptance', async () => {
    const { client, port, value } = fixture();
    port.start.mockRejectedValue(new Error('unsafe transport detail with token=synthetic-private'));
    expect(await client.ensureStarted(value)).toEqual({ temporalRunId: RUN });
    expect(port.start).toHaveBeenCalledTimes(1);
    expect(port.describe).toHaveBeenCalledTimes(2);
    await client.close();
  });

  it('keeps an unconfirmed start unavailable when actual execution cannot be described', async () => {
    const { client, port, value } = fixture();
    port.describe.mockReset().mockResolvedValue(undefined);
    port.start.mockRejectedValue(new Error('headers: synthetic-private'));
    await expect(client.ensureStarted(value)).rejects.toEqual(
      new TemporalHandoffError('unavailable'),
    );
    expect(port.start).toHaveBeenCalledTimes(1);
    await client.close();
  });

  it('adopts a matching already-existing execution without starting again', async () => {
    const { client, port, value } = fixture();
    port.describe.mockReset().mockResolvedValue(proof(value));
    expect(await client.ensureStarted(value)).toEqual({ temporalRunId: RUN });
    expect(port.start).not.toHaveBeenCalled();
    expect(port.retentionSeconds).not.toHaveBeenCalled();
    await client.close();
  });

  it('pins a committed Temporal run ID, and never recreates a missing recorded execution', async () => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    port.describe.mockReset().mockResolvedValue(undefined);
    await expect(client.ensureStarted(value)).rejects.toEqual(new TemporalHandoffError('expired'));
    expect(port.describe.mock.calls[0]?.slice(0, 2)).toEqual([value.workflowId, RUN]);
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it.each([
    ['workflowId', 'different-workflow'],
    ['runId', 'not-a-run'],
    ['type', 'differentWorkflow'],
    ['taskQueue', 'different-queue'],
    ['inputDigest', '0'.repeat(64)],
    ['memo', { ctr_contract_version: 'other', ctr_input_sha256: handoff().inputDigest }],
    ['memo', { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: '0'.repeat(64) }],
    [
      'memo',
      {
        ctr_contract_version: 'queued-mock-v1',
        ctr_input_sha256: handoff().inputDigest,
        extra: true,
      },
    ],
  ])('rejects conflicting execution %s before acknowledgment', async (field, changed) => {
    const { client, port, value } = fixture();
    port.describe.mockReset().mockResolvedValue({ ...proof(value), [field]: changed });
    await expect(client.ensureStarted(value)).rejects.toEqual(new TemporalHandoffError('conflict'));
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it('rejects a different existing run ID even when all other memo identities match', async () => {
    const { client, port } = fixture();
    const value = handoff({
      state: 'started',
      temporalRunId: '88888888-8888-4888-8888-888888888888',
    });
    port.describe.mockReset().mockResolvedValue(proof(value));
    await expect(client.ensureStarted(value)).rejects.toEqual(new TemporalHandoffError('conflict'));
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it('can retry an absent unaccepted start after the actual 120-second SQS visibility lease', async () => {
    const { port, value } = fixture();
    let clock = NOW;
    const client = createTemporalHandoffClient(port, { now: () => clock });
    port.describe
      .mockReset()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(proof(value));
    port.start.mockRejectedValueOnce(new Error('Synthetic unaccepted transport failure'));
    await expect(client.ensureStarted(value)).rejects.toEqual(
      new TemporalHandoffError('unavailable'),
    );
    clock += 120_000;
    await expect(client.ensureStarted(value)).resolves.toEqual({ temporalRunId: RUN });
    expect(port.start).toHaveBeenCalledTimes(2);
    expect(port.start.mock.calls[1]![0].input).toEqual(port.start.mock.calls[0]![0].input);
    await client.close();
  });

  it.each([-1, 600_001])(
    'refuses a not-found recreation outside the retry window: age %s',
    async (age) => {
      const { client, port } = fixture();
      await expect(
        client.ensureStarted(handoff({ attemptedAt: new Date(NOW - age).toISOString() })),
      ).rejects.toEqual(new TemporalHandoffError('expired'));
      expect(port.start).not.toHaveBeenCalled();
      expect(port.retentionSeconds).not.toHaveBeenCalled();
      await client.close();
    },
  );

  it.each([0, 86_399, 86_400.5, Infinity])(
    'refuses insufficient or unprovable namespace retention %s',
    async (retention) => {
      const { client, port, value } = fixture();
      port.retentionSeconds.mockResolvedValue(retention);
      await expect(client.ensureStarted(value)).rejects.toEqual(
        new TemporalHandoffError('expired'),
      );
      expect(port.start).not.toHaveBeenCalled();
      await client.close();
    },
  );

  it('rechecks the first-attempt age after an asynchronous namespace read', async () => {
    const { port, value } = fixture();
    let now = NOW;
    const client = createTemporalHandoffClient(port, { now: () => now });
    port.retentionSeconds.mockImplementation(async () => {
      now += 600_001;
      return 86_400;
    });
    await expect(client.ensureStarted(value)).rejects.toEqual(new TemporalHandoffError('expired'));
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it.each([
    { state: 'prepared' as const },
    { namespace: 'wrong-namespace' },
    { workflowId: 'wrong-workflow' },
    { inputDigest: '0'.repeat(64) },
    { headSha: 'invalid' },
    { agentQueue: 'reference-orchestration-v1' },
  ])('rejects uncommitted or conflicting handoff metadata before RPC: %j', async (overrides) => {
    const { client, port } = fixture();
    await expect(client.ensureStarted(handoff(overrides))).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    expect(port.describe).not.toHaveBeenCalled();
    await client.close();
  });

  it('never starts a durable cancelled handoff', async () => {
    const { client, port } = fixture();
    await expect(client.ensureStarted(handoff({ state: 'cancelled' }))).rejects.toEqual(
      new TemporalHandoffError('cancelled'),
    );
    expect(port.describe).not.toHaveBeenCalled();
    await client.close();
  });

  it('snapshots admitted inputs before resolver awaits and refuses getters without evaluating them', async () => {
    const { client, port, value } = fixture();
    const changed = { ...value };
    port.retentionSeconds.mockImplementation(async () => {
      changed.repository = 'attacker/changed';
      changed.agentQueue = 'changed-queue';
      return 86_400;
    });
    expect(await client.ensureStarted(changed)).toEqual({ temporalRunId: RUN });
    expect(port.start.mock.calls[0]?.[0].input.repository).toBe('owned/repository');
    expect(port.start.mock.calls[0]?.[0].input.agentTaskQueue).toBe(value.agentQueue);
    const getter = vi.fn(() => {
      throw new Error('private getter detail');
    });
    Object.defineProperty(changed, 'repository', { get: getter });
    await expect(client.ensureStarted(changed)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    expect(getter).not.toHaveBeenCalled();
    await client.close();
  });

  it('certifies only handoff identity, without converting a failed review into a passing result', async () => {
    const { client, port, value } = fixture();
    const failed = { ...proof(value), status: { name: 'FAILED' } };
    port.describe.mockReset().mockResolvedValue(failed);
    const result = await client.ensureStarted(value);
    expect(result).toEqual({ temporalRunId: RUN });
    expect(Object.keys(result)).toEqual(['temporalRunId']);
    await client.close();
  });

  it('does not report confirmation after cancellation during an accepted start', async () => {
    const { client, port, value } = fixture();
    const controller = new AbortController();
    port.start.mockImplementation(async () => {
      controller.abort();
      return RUN;
    });
    await expect(client.ensureStarted(value, controller.signal)).rejects.toEqual(
      new TemporalHandoffError('cancelled'),
    );
    expect(port.describe).toHaveBeenCalledTimes(1);
    await client.close();
  });

  it('waits for aborted transport cleanup before closing the owned connection', async () => {
    const { client, port, value } = fixture();
    const cleanup = deferred<void>();
    port.describe.mockImplementation(
      async (_id, _run, scope) =>
        new Promise<never>((_, reject) => {
          scope.signal.addEventListener(
            'abort',
            () => {
              void cleanup.promise.then(() => reject(new Error('private transport detail')));
            },
            { once: true },
          );
        }),
    );
    const execution = client.ensureStarted(value);
    const rejected = expect(execution).rejects.toEqual(new TemporalHandoffError('cancelled'));
    const close = client.close();
    await Promise.resolve();
    expect(port.close).not.toHaveBeenCalled();
    cleanup.resolve();
    await rejected;
    await close;
    expect(port.close).toHaveBeenCalledTimes(1);
    await client.close();
    expect(port.close).toHaveBeenCalledTimes(1);
    await expect(client.ensureStarted(value)).rejects.toEqual(
      new TemporalHandoffError('cancelled'),
    );
  });

  it('forwards deadline cancellation and sanitizes timed-out protocol details', async () => {
    vi.useFakeTimers();
    const { port, value } = fixture();
    port.describe.mockImplementation(
      async (_id, _run, scope) =>
        new Promise<never>((_, reject) => {
          scope.signal.addEventListener('abort', () => reject(new Error('secret body')), {
            once: true,
          });
        }),
    );
    const client = createTemporalHandoffClient(port, { now: () => NOW, timeoutMs: 100 });
    const expected = expect(client.ensureStarted(value)).rejects.toEqual(
      new TemporalHandoffError('unavailable'),
    );
    await vi.advanceTimersByTimeAsync(100);
    await expected;
    expect(vi.getTimerCount()).toBe(0);
    await client.close();
  });
});

describe('pinned SDK wrapper with fake typed SDK operations', () => {
  function sdkFixture() {
    const value = handoff();
    const describe = vi.fn(async () => proof(value));
    const start = vi.fn(async () => ({ firstExecutionRunId: RUN }));
    const cancel = vi.fn(async () => {});
    const getHandle = vi.fn(() => ({ describe, cancel }));
    const workflow = { start, getHandle } as unknown as Client['workflow'];
    const history = {
      history: {
        events: [
          {
            eventId: 1,
            eventType: 1,
            workflowExecutionStartedEventAttributes: {
              workflowType: { name: 'queuedReviewWorkflowV1' },
              taskQueue: { name: value.orchestratorQueue },
              input: {
                payloads: [defaultPayloadConverter.toPayload(workflowHandoffInput(value))!],
              },
            },
          },
        ],
      },
    };
    const connection = {
      workflowService: {
        describeNamespace: vi.fn(async () => ({
          namespaceInfo: { name: value.namespace },
          config: { workflowExecutionRetentionTtl: { seconds: 86_400 } },
        })),
        getWorkflowExecutionHistory: vi.fn(async () => history),
      },
      withDeadline: vi.fn(async <T>(_deadline: number | Date, run: () => Promise<T>) => run()),
      withAbortSignal: vi.fn(async <T>(_signal: AbortSignal, run: () => Promise<T>) => run()),
      close: vi.fn(async () => {}),
    };
    const port = createSdkTemporalHandoffPort(
      { workflow },
      connection as unknown as Pick<
        Connection,
        'workflowService' | 'withDeadline' | 'withAbortSignal' | 'close'
      >,
      value.namespace,
    );
    const scope = { signal: new AbortController().signal, deadline: NOW + 1000 };
    return { value, describe, start, getHandle, cancel, connection, port, scope, history };
  }

  it('requires matching RUNNING status and cancels the exact SDK handle under the scope', async () => {
    const { value, port, scope, describe, getHandle, cancel, connection, history } = sdkFixture();
    describe.mockResolvedValue(
      Object.assign(proof(value), { status: { code: 1, name: 'RUNNING' } }),
    );
    expect((await port.describe(value.workflowId, RUN, scope))?.running).toBe(true);
    await port.cancel!(value.workflowId, RUN, scope);
    expect(getHandle).toHaveBeenLastCalledWith(value.workflowId, RUN);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(connection.withDeadline).toHaveBeenLastCalledWith(scope.deadline, expect.any(Function));
    expect(connection.withAbortSignal).toHaveBeenLastCalledWith(scope.signal, expect.any(Function));
    describe.mockResolvedValue(
      Object.assign(proof(value), { status: { code: 2, name: 'RUNNING' } }),
    );
    expect((await port.describe(value.workflowId, RUN, scope))?.running).toBeUndefined();
    history.history.events[0]!.workflowExecutionStartedEventAttributes.input.payloads = [
      defaultPayloadConverter.toPayload({
        ...workflowHandoffInput(value),
        repository: 'changed/repository',
      })!,
    ];
    describe.mockResolvedValue(
      Object.assign(proof(value), { status: { code: 1, name: 'RUNNING' } }),
    );
    const client = createTemporalHandoffClient(port, { now: () => NOW });
    await expect(
      client.requestCancellation(handoff({ state: 'started', temporalRunId: RUN })),
    ).rejects.toEqual(new TemporalHandoffError('conflict'));
    expect(cancel).toHaveBeenCalledTimes(1);
    await client.close();
  });

  it('accepts service terminal status only when SDK status code and name agree', async () => {
    const { value, port, scope, describe } = sdkFixture();
    describe.mockResolvedValue(
      Object.assign(proof(value), { status: { code: 7, name: 'TIMED_OUT' } }),
    );
    expect((await port.describe(value.workflowId, RUN, scope))?.terminalStatus).toBe('TIMED_OUT');
    describe.mockResolvedValue(
      Object.assign(proof(value), { status: { code: 2, name: 'TIMED_OUT' } }),
    );
    expect((await port.describe(value.workflowId, RUN, scope))?.terminalStatus).toBeUndefined();
  });

  it('always sends REJECT_DUPLICATE/FAIL and bounded metadata-only workflow arguments', async () => {
    const { value, port, scope, start, connection } = sdkFixture();
    const request = {
      workflowId: value.workflowId,
      taskQueue: value.orchestratorQueue,
      input: workflowHandoffInput(value),
      memo: {
        ctr_contract_version: 'queued-mock-v1' as const,
        ctr_input_sha256: value.inputDigest,
      },
    };
    expect(await port.start(request, scope)).toBe(RUN);
    expect(start).toHaveBeenCalledWith('queuedReviewWorkflowV1', {
      workflowId: value.workflowId,
      taskQueue: value.orchestratorQueue,
      args: [request.input],
      memo: request.memo,
      workflowIdReusePolicy: 'REJECT_DUPLICATE',
      workflowIdConflictPolicy: 'FAIL',
      workflowExecutionTimeout: 120_000,
    });
    expect(connection.withDeadline.mock.calls[0]?.[0]).toBe(scope.deadline);
    expect(connection.withAbortSignal.mock.calls[0]?.[0]).toBe(scope.signal);
  });

  it('uses the namespace RPC and exact pinned handle, and distinguishes genuine SDK not-found', async () => {
    const { value, port, scope, describe, getHandle, connection } = sdkFixture();
    expect(await port.retentionSeconds(scope)).toBe(86_400);
    expect(connection.workflowService.describeNamespace).toHaveBeenCalledWith({
      namespace: value.namespace,
    });
    expect(await port.describe(value.workflowId, RUN, scope)).toEqual(proof(value));
    expect(getHandle).toHaveBeenCalledWith(value.workflowId, RUN);
    expect(connection.workflowService.getWorkflowExecutionHistory).toHaveBeenCalledWith({
      namespace: value.namespace,
      execution: { workflowId: value.workflowId, runId: RUN },
      maximumPageSize: 1,
      waitNewEvent: false,
      historyEventFilterType: 1,
      skipArchival: true,
    });
    describe.mockRejectedValueOnce(new WorkflowNotFoundError('missing', value.workflowId, RUN));
    expect(await port.describe(value.workflowId, RUN, scope)).toBeUndefined();
    describe.mockRejectedValueOnce(new Error('not a genuine not-found'));
    await expect(port.describe(value.workflowId, RUN, scope)).rejects.toThrow(
      'not a genuine not-found',
    );
  });

  it('rejects a matching memo when the actual Started input names another repository', async () => {
    const { value, port, start, history } = sdkFixture();
    history.history.events[0]!.workflowExecutionStartedEventAttributes.input.payloads = [
      defaultPayloadConverter.toPayload({
        ...workflowHandoffInput(value),
        repository: 'changed/repository',
      })!,
    ];
    const client = createTemporalHandoffClient(port, { now: () => NOW });
    await expect(client.ensureStarted(value)).rejects.toEqual(new TemporalHandoffError('conflict'));
    expect(start).not.toHaveBeenCalled();
    await client.close();
  });

  it.each([
    { extra: 'unexpected-field' },
    { contractVersion: 'different-contract' },
    { pullRequestNumber: 0 },
  ])('rejects unknown or malformed Started-input contracts: %j', async (changes) => {
    const { value, port, scope, history } = sdkFixture();
    history.history.events[0]!.workflowExecutionStartedEventAttributes.input.payloads = [
      defaultPayloadConverter.toPayload({ ...workflowHandoffInput(value), ...changes })!,
    ];
    await expect(port.describe(value.workflowId, RUN, scope)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
  });

  it('bounds raw input bytes before JSON decoding, with no full-history fetch', async () => {
    const { value, port, scope, history } = sdkFixture();
    history.history.events[0]!.workflowExecutionStartedEventAttributes.input.payloads = [
      {
        metadata: { encoding: Buffer.from('json/plain') },
        data: Buffer.from('x'.repeat(16_385)),
      },
    ];
    const decode = vi.spyOn(defaultPayloadConverter, 'fromPayload');
    await expect(port.describe(value.workflowId, RUN, scope)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it('rejects extra arguments or an oversized event page instead of guessing a start identity', async () => {
    const { value, port, scope, history } = sdkFixture();
    const first = history.history.events[0]!;
    const payload = first.workflowExecutionStartedEventAttributes.input.payloads[0]!;
    first.workflowExecutionStartedEventAttributes.input.payloads.push(payload);
    await expect(port.describe(value.workflowId, RUN, scope)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    first.workflowExecutionStartedEventAttributes.input.payloads.pop();
    history.history.events = Array.from({ length: 33 }, () => first);
    await expect(port.describe(value.workflowId, RUN, scope)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
  });

  it.each([
    'evil.example:7233',
    'localhost:7233',
    '127.0.0.1:0',
    '127.0.0.1:65536',
    'http://127.0.0.1:7233',
  ])(
    'refuses a nonliteral-loopback or invalid endpoint without opening a connection: %s',
    async (address) => {
      const connect = vi.spyOn(Connection, 'connect');
      await expect(
        openTemporalHandoff({ address, namespace: handoff().namespace }),
      ).rejects.toEqual(new TemporalHandoffError('conflict'));
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it('sanitizes actual connection failures and refuses an already-cancelled bootstrap', async () => {
    const connect = vi
      .spyOn(Connection, 'connect')
      .mockRejectedValue(new Error('secret connection detail'));
    await expect(
      openTemporalHandoff({ address: '127.0.0.1:7233', namespace: handoff().namespace }),
    ).rejects.toEqual(new TemporalHandoffError('unavailable'));
    const controller = new AbortController();
    controller.abort();
    await expect(
      openTemporalHandoff(
        { address: '127.0.0.1:7233', namespace: handoff().namespace },
        controller.signal,
      ),
    ).rejects.toEqual(new TemporalHandoffError('cancelled'));
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe('pinned terminal service status', () => {
  it.each([
    ['COMPLETED', 'completed'],
    ['FAILED', 'failed'],
    ['CANCELLED', 'cancelled'],
    ['TIMED_OUT', 'timed_out'],
    ['TERMINATED', 'terminated'],
    ['RUNNING', undefined],
    ['CONTINUED_AS_NEW', undefined],
    ['UNKNOWN', undefined],
  ] as const)('maps only verified %s for the exact pinned execution', async (name, expected) => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    port.describe.mockReset().mockResolvedValue({ ...proof(value), terminalStatus: name });
    expect(await client.terminalStatus(value)).toBe(expected);
    expect(port.describe.mock.calls[0]?.slice(0, 2)).toEqual([value.workflowId, RUN]);
    await client.close();
  });
  it('rejects a terminal response for a different execution or input', async () => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    port.describe.mockReset().mockResolvedValue({
      ...proof(value),
      runId: '99999999-9999-4999-8999-999999999999',
      terminalStatus: 'FAILED',
    });
    await expect(client.terminalStatus(value)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    port.describe.mockResolvedValue({
      ...proof(value),
      inputDigest: 'd'.repeat(64),
      terminalStatus: 'FAILED',
    });
    await expect(client.terminalStatus(value)).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    port.describe.mockResolvedValue(undefined);
    expect(await client.terminalStatus(value)).toBeUndefined();
    await client.close();
  });
});

describe('pinned cancellation', () => {
  it('recovers only verified existing executions without ever starting one', async () => {
    const { client, port, value } = fixture();
    expect(await client.findStarted(value)).toBeUndefined();
    expect(await client.findStarted(value)).toEqual({ temporalRunId: RUN });
    port.describe.mockResolvedValueOnce({ ...proof(value), inputDigest: 'f'.repeat(64) });
    await expect(client.findStarted(value)).rejects.toMatchObject({ reason: 'conflict' });
    expect(port.start).not.toHaveBeenCalled();
    expect(port.cancel).not.toHaveBeenCalled();
    await client.close();
  });

  it('requests cancellation only after verifying the exact started execution and retries safely', async () => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    port.describe.mockReset().mockResolvedValue({ ...proof(value), running: true });
    port.cancel.mockRejectedValueOnce(new Error('private transport detail'));
    await expect(client.requestCancellation(value)).rejects.toEqual(
      new TemporalHandoffError('unavailable'),
    );
    await expect(client.requestCancellation(value)).resolves.toBe('requested');
    expect(port.describe.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [value.workflowId, RUN],
      [value.workflowId, RUN],
    ]);
    expect(port.cancel.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [value.workflowId, RUN],
      [value.workflowId, RUN],
    ]);
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it.each(['COMPLETED', 'FAILED', 'CANCELLED', 'TERMINATED', 'TIMED_OUT'])(
    'recognizes verified terminal %s without cancellation',
    async (terminalStatus) => {
      const { client, port } = fixture();
      const value = handoff({ state: 'started', temporalRunId: RUN });
      port.describe.mockReset().mockResolvedValue({ ...proof(value), terminalStatus });
      await expect(client.requestCancellation(value)).resolves.toBe('terminal');
      expect(port.cancel).not.toHaveBeenCalled();
      await client.close();
    },
  );

  it('refuses missing, ambiguous, conflicting or forged execution evidence', async () => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    for (const evidence of [
      undefined,
      proof(value),
      { ...proof(value), terminalStatus: 'CONTINUED_AS_NEW' },
      { ...proof(value), running: true as const, terminalStatus: 'FAILED' },
      { ...proof(value), running: true as const, inputDigest: '0'.repeat(64) },
      { ...proof(value), running: true as const, runId: '99999999-9999-4999-8999-999999999999' },
    ]) {
      port.describe.mockReset().mockResolvedValue(evidence);
      await expect(client.requestCancellation(value)).rejects.toBeInstanceOf(TemporalHandoffError);
    }
    await expect(client.requestCancellation(handoff())).rejects.toEqual(
      new TemporalHandoffError('conflict'),
    );
    await expect(
      client.requestCancellation(
        handoff({ state: 'started', temporalRunId: RUN, namespace: 'other' }),
      ),
    ).rejects.toEqual(new TemporalHandoffError('conflict'));
    expect(port.cancel).not.toHaveBeenCalled();
    expect(port.start).not.toHaveBeenCalled();
    await client.close();
  });

  it('does not cancel when aborted before or during description', async () => {
    const { client, port } = fixture();
    const value = handoff({ state: 'started', temporalRunId: RUN });
    const controller = new AbortController();
    port.describe.mockReset().mockImplementation(async () => {
      controller.abort();
      return { ...proof(value), running: true };
    });
    await expect(client.requestCancellation(value, controller.signal)).rejects.toEqual(
      new TemporalHandoffError('cancelled'),
    );
    await expect(client.requestCancellation(value, controller.signal)).rejects.toEqual(
      new TemporalHandoffError('cancelled'),
    );
    expect(port.cancel).not.toHaveBeenCalled();
    await client.close();
  });
});
