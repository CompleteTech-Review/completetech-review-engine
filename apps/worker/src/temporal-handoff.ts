import type { ReviewTransportStatus } from '@ctr/db';
import { Client, Connection, defaultPayloadConverter } from '@temporalio/client';
import { WorkflowNotFoundError } from '@temporalio/common';
import {
  workflowHandoffDigest,
  workflowHandoffInput,
  type WorkflowHandoff,
  type WorkflowHandoffInput,
} from '@ctr/queue';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const CONTRACT = 'queued-mock-v1';
const WORKFLOW = 'queuedReviewWorkflowV1';
const RETENTION_SECONDS = 86_400;
// Covers the 120-second queue visibility lease and bounded first processing,
// while remaining far below the independently verified one-day retention.
const START_WINDOW_MS = 10 * 60_000;

export const queuedWorkflowInput = workflowHandoffInput;
export const queuedWorkflowDigest = workflowHandoffDigest;

export class TemporalHandoffError extends Error {
  constructor(readonly reason: 'unavailable' | 'conflict' | 'cancelled' | 'expired') {
    super(`Temporal handoff ${reason}`);
    this.name = 'TemporalHandoffError';
  }
}

export interface TemporalHandoffScope {
  readonly signal: AbortSignal;
  /** One absolute deadline for all RPCs belonging to this handoff attempt. */
  readonly deadline: number;
}

export interface TemporalExecutionProof {
  readonly workflowId: string;
  readonly runId: string;
  readonly type: string;
  readonly taskQueue: string;
  /** Calculated from the actual first Started-event payload, not copied from memo. */
  readonly inputDigest: string;
  readonly memo?: Readonly<Record<string, unknown>>;
  readonly terminalStatus?: string;
  /** Present only when the service status code and name both prove RUNNING. */
  readonly running?: true;
}

export interface TemporalStartRequest {
  readonly workflowId: string;
  readonly taskQueue: string;
  readonly input: WorkflowHandoffInput;
  readonly memo: Readonly<{
    ctr_contract_version: 'queued-mock-v1';
    ctr_input_sha256: string;
  }>;
}

/** Trusted transport port. The SDK implementation enforces scope cancellation/deadlines. */
export interface TemporalHandoffPort {
  readonly namespace: string;
  retentionSeconds(scope: TemporalHandoffScope): Promise<number>;
  describe(
    workflowId: string,
    runId: string | undefined,
    scope: TemporalHandoffScope,
  ): Promise<TemporalExecutionProof | undefined>;
  start(request: TemporalStartRequest, scope: TemporalHandoffScope): Promise<string>;
  cancel?(workflowId: string, runId: string, scope: TemporalHandoffScope): Promise<void>;
  close(): Promise<void>;
}

function fail(reason: TemporalHandoffError['reason']): never {
  throw new TemporalHandoffError(reason);
}

/** Avoid retaining getters or a caller's mutable handoff across any network await. */
function snapshot(value: WorkflowHandoff): WorkflowHandoff {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('conflict');
    const fields = Object.getOwnPropertyDescriptors(value);
    const required = [
      'referenceId',
      'tenantId',
      'runId',
      'snapshotId',
      'headSha',
      'contentHash',
      'repository',
      'pullNumber',
      'workflowId',
      'namespace',
      'orchestratorQueue',
      'agentQueue',
      'inputDigest',
      'state',
    ] as const;
    const requiredSet: ReadonlySet<string> = new Set(required);
    for (const key of [...required, 'attemptedAt', 'temporalRunId']) {
      if (
        (key in fields && !('value' in fields[key]!)) ||
        (requiredSet.has(key) && !(key in fields))
      )
        return fail('conflict');
    }
    if (required.some((key) => key !== 'pullNumber' && typeof fields[key]?.value !== 'string'))
      return fail('conflict');
    const copy = Object.fromEntries(
      [...required, 'attemptedAt', 'temporalRunId'].map((key) => [
        key,
        fields[key]?.value as unknown,
      ]),
    ) as unknown as WorkflowHandoff;
    if (
      !UUID.test(copy.referenceId) ||
      !UUID.test(copy.tenantId) ||
      !UUID.test(copy.runId) ||
      !UUID.test(copy.snapshotId) ||
      !SHA.test(copy.headSha) ||
      !DIGEST.test(copy.contentHash) ||
      !REPOSITORY.test(copy.repository) ||
      !Number.isSafeInteger(copy.pullNumber) ||
      copy.pullNumber < 1 ||
      copy.workflowId !== `ctr-queued-review-v1-${copy.runId}` ||
      !LABEL.test(copy.namespace) ||
      !LABEL.test(copy.orchestratorQueue) ||
      !LABEL.test(copy.agentQueue) ||
      copy.orchestratorQueue === copy.agentQueue ||
      !DIGEST.test(copy.inputDigest) ||
      !['starting', 'started', 'cancelled'].includes(copy.state) ||
      (copy.state !== 'cancelled' &&
        (typeof copy.attemptedAt !== 'string' || !Number.isFinite(Date.parse(copy.attemptedAt)))) ||
      (copy.state === 'cancelled' && copy.attemptedAt !== undefined) ||
      (copy.state === 'started'
        ? typeof copy.temporalRunId !== 'string' || !UUID.test(copy.temporalRunId)
        : copy.temporalRunId !== undefined) ||
      workflowHandoffDigest(workflowHandoffInput(copy)) !== copy.inputDigest
    )
      return fail('conflict');
    return Object.freeze(copy);
  } catch {
    return fail('conflict');
  }
}

function verify(
  value: TemporalExecutionProof,
  handoff: WorkflowHandoff,
  expectedRunId?: string,
): string {
  if (
    value.workflowId !== handoff.workflowId ||
    typeof value.runId !== 'string' ||
    !UUID.test(value.runId) ||
    (expectedRunId !== undefined && value.runId !== expectedRunId) ||
    value.type !== WORKFLOW ||
    value.taskQueue !== handoff.orchestratorQueue ||
    value.inputDigest !== handoff.inputDigest ||
    value.memo?.['ctr_contract_version'] !== CONTRACT ||
    value.memo?.['ctr_input_sha256'] !== handoff.inputDigest ||
    Object.keys(value.memo ?? {}).length !== 2
  )
    return fail('conflict');
  return value.runId;
}

function actualInputDigest(value: unknown): string {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('conflict');
    const keys = [
      'contractVersion',
      'tenantId',
      'repository',
      'pullRequestNumber',
      'headSha',
      'persistedRunId',
      'snapshotId',
      'contentHash',
      'agentTaskQueue',
    ] as const;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (
      Object.keys(descriptors).length !== keys.length ||
      keys.some((key) => !descriptors[key] || !('value' in descriptors[key]!))
    )
      return fail('conflict');
    const fields: Record<string, unknown> = Object.fromEntries(
      keys.map((key) => [key, descriptors[key]!.value as unknown]),
    );
    if (
      fields['contractVersion'] !== CONTRACT ||
      typeof fields['tenantId'] !== 'string' ||
      !UUID.test(fields['tenantId']) ||
      typeof fields['repository'] !== 'string' ||
      !REPOSITORY.test(fields['repository']) ||
      !Number.isSafeInteger(fields['pullRequestNumber']) ||
      (fields['pullRequestNumber'] as number) < 1 ||
      typeof fields['headSha'] !== 'string' ||
      !SHA.test(fields['headSha']) ||
      typeof fields['persistedRunId'] !== 'string' ||
      !UUID.test(fields['persistedRunId']) ||
      typeof fields['snapshotId'] !== 'string' ||
      !UUID.test(fields['snapshotId']) ||
      typeof fields['contentHash'] !== 'string' ||
      !DIGEST.test(fields['contentHash']) ||
      typeof fields['agentTaskQueue'] !== 'string' ||
      !LABEL.test(fields['agentTaskQueue'])
    )
      return fail('conflict');
    return workflowHandoffDigest(fields as unknown as WorkflowHandoffInput);
  } catch {
    return fail('conflict');
  }
}

export interface TemporalHandoffClient {
  findStarted(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<Readonly<{ temporalRunId: string }> | undefined>;
  ensureStarted(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<Readonly<{ temporalRunId: string }>>;
  terminalStatus(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<ReviewTransportStatus | undefined>;
  requestCancellation(
    handoff: WorkflowHandoff,
    signal?: AbortSignal,
  ): Promise<'requested' | 'terminal'>;
  close(): Promise<void>;
}

/** A verified start is a durable handoff, not a claim that the review passed. */
export function createTemporalHandoffClient(
  port: TemporalHandoffPort,
  options: { timeoutMs?: number; now?: () => number } = {},
): TemporalHandoffClient {
  const namespace = port.namespace;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const now = options.now ?? Date.now;
  if (
    !LABEL.test(namespace) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 30_000
  )
    return fail('conflict');
  const closing = new AbortController();
  const active = new Set<Promise<unknown>>();
  let closed = false;
  let closePromise: Promise<void> | undefined;

  async function perform(handoff: WorkflowHandoff, scope: TemporalHandoffScope) {
    const check = () => {
      if (scope.signal.aborted) return fail('cancelled');
    };
    check();
    if (handoff.namespace !== namespace) return fail('conflict');
    const prior = await port.describe(handoff.workflowId, handoff.temporalRunId, scope);
    check();
    if (prior)
      return Object.freeze({ temporalRunId: verify(prior, handoff, handoff.temporalRunId) });
    // Never recreate a recorded execution after deletion or retention expiry.
    if (handoff.state === 'started') return fail('expired');
    const age = now() - Date.parse(handoff.attemptedAt!);
    if (!Number.isFinite(age) || age < 0 || age > START_WINDOW_MS) return fail('expired');
    const retention = await port.retentionSeconds(scope);
    check();
    if (!Number.isSafeInteger(retention) || retention < RETENTION_SECONDS) return fail('expired');
    // Recheck age after the namespace RPC; it cannot extend the safe retry window.
    const retryAge = now() - Date.parse(handoff.attemptedAt!);
    if (retryAge < 0 || retryAge > START_WINDOW_MS) return fail('expired');
    const request = Object.freeze({
      workflowId: handoff.workflowId,
      taskQueue: handoff.orchestratorQueue,
      input: workflowHandoffInput(handoff),
      memo: Object.freeze({
        ctr_contract_version: CONTRACT,
        ctr_input_sha256: handoff.inputDigest,
      }),
    });
    let returnedRunId: string | undefined;
    try {
      returnedRunId = await port.start(request, scope);
      if (!UUID.test(returnedRunId)) return fail('conflict');
    } catch (error) {
      if (error instanceof TemporalHandoffError) throw error;
      // AlreadyStarted and a lost accepted response both require actual description.
      // A not-found response below leaves the starting row/message unresolved.
    }
    check();
    const description = await port.describe(handoff.workflowId, returnedRunId, scope);
    check();
    if (!description) return fail('unavailable');
    return Object.freeze({ temporalRunId: verify(description, handoff, returnedRunId) });
  }

  async function withDeadline<T>(
    signal: AbortSignal | undefined,
    action: (scope: TemporalHandoffScope) => Promise<T>,
  ): Promise<T> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    timer.unref();
    const scope = Object.freeze({
      signal: AbortSignal.any([closing.signal, deadline.signal, ...(signal ? [signal] : [])]),
      deadline: now() + timeoutMs,
    });
    const operation = action(scope);
    active.add(operation);
    try {
      const result = await operation;
      if (signal?.aborted || closing.signal.aborted) return fail('cancelled');
      if (deadline.signal.aborted) return fail('unavailable');
      return result;
    } catch (error) {
      if (signal?.aborted || closing.signal.aborted) return fail('cancelled');
      if (deadline.signal.aborted) return fail('unavailable');
      if (error instanceof TemporalHandoffError) throw error;
      return fail('unavailable');
    } finally {
      clearTimeout(timer);
      active.delete(operation);
    }
  }

  return Object.freeze({
    async ensureStarted(value: WorkflowHandoff, signal?: AbortSignal) {
      if (closed || signal?.aborted) return fail('cancelled');
      const handoff = snapshot(value);
      if (handoff.state === 'cancelled') return fail('cancelled');
      return withDeadline(signal, (scope) => perform(handoff, scope));
    },
    async findStarted(value: WorkflowHandoff, signal?: AbortSignal) {
      if (closed || signal?.aborted) return fail('cancelled');
      const handoff = snapshot(value);
      if (handoff.state !== 'starting' || handoff.namespace !== namespace) return fail('conflict');
      return withDeadline(signal, async (scope) => {
        const proof = await port.describe(handoff.workflowId, undefined, scope);
        return proof ? Object.freeze({ temporalRunId: verify(proof, handoff) }) : undefined;
      });
    },
    async terminalStatus(value: WorkflowHandoff, signal?: AbortSignal) {
      if (closed || signal?.aborted) return fail('cancelled');
      const handoff = snapshot(value);
      if (handoff.state !== 'started' || !handoff.temporalRunId || handoff.namespace !== namespace)
        return fail('conflict');
      return withDeadline(signal, async (scope) => {
        const proof = await port.describe(handoff.workflowId, handoff.temporalRunId, scope);
        if (!proof) return undefined;
        verify(proof, handoff, handoff.temporalRunId);
        switch (proof.terminalStatus) {
          case 'COMPLETED':
            return 'completed' as const;
          case 'FAILED':
            return 'failed' as const;
          case 'CANCELLED':
            return 'cancelled' as const;
          case 'TIMED_OUT':
            return 'timed_out' as const;
          case 'TERMINATED':
            return 'terminated' as const;
          default:
            return undefined;
        }
      });
    },
    async requestCancellation(value: WorkflowHandoff, signal?: AbortSignal) {
      if (closed || signal?.aborted) return fail('cancelled');
      const handoff = snapshot(value);
      if (handoff.state !== 'started' || !handoff.temporalRunId || handoff.namespace !== namespace)
        return fail('conflict');
      const runId = handoff.temporalRunId;
      return withDeadline(signal, async (scope) => {
        const proof = await port.describe(handoff.workflowId, runId, scope);
        if (scope.signal.aborted) return fail('cancelled');
        if (!proof) return fail('unavailable');
        verify(proof, handoff, runId);
        if (proof.running === true && proof.terminalStatus !== undefined)
          return fail('unavailable');
        if (
          ['COMPLETED', 'FAILED', 'CANCELLED', 'TERMINATED', 'TIMED_OUT'].includes(
            proof.terminalStatus ?? '',
          )
        )
          return 'terminal' as const;
        if (proof.running !== true || proof.terminalStatus !== undefined || !port.cancel)
          return fail('unavailable');
        await port.cancel(handoff.workflowId, runId, scope);
        return 'requested' as const;
      });
    },
    close() {
      if (!closePromise) {
        closed = true;
        closing.abort();
        closePromise = (async () => {
          await Promise.allSettled([...active]);
          try {
            await port.close();
          } catch {
            return fail('unavailable');
          }
        })();
      }
      return closePromise;
    },
  });
}

/** Pinned SDK calls use native gRPC cancellation/deadlines, not abandoned Promise races. */
export function createSdkTemporalHandoffPort(
  client: Pick<Client, 'workflow'>,
  connection: Pick<Connection, 'workflowService' | 'withDeadline' | 'withAbortSignal' | 'close'>,
  namespace: string,
): TemporalHandoffPort {
  const scoped = <T>(scope: TemporalHandoffScope, operation: () => Promise<T>) =>
    connection.withDeadline(scope.deadline, () =>
      connection.withAbortSignal(scope.signal, operation),
    );
  return Object.freeze({
    namespace,
    async retentionSeconds(scope: TemporalHandoffScope) {
      const result = await scoped(scope, () =>
        connection.workflowService.describeNamespace({ namespace }),
      );
      if (result.namespaceInfo?.name !== namespace) return fail('conflict');
      const seconds = String(result.config?.workflowExecutionRetentionTtl?.seconds ?? '');
      if (!/^[1-9][0-9]{0,12}$/.test(seconds)) return fail('expired');
      const value = Number(seconds);
      if (!Number.isSafeInteger(value)) return fail('expired');
      return value;
    },
    async describe(workflowId: string, runId: string | undefined, scope: TemporalHandoffScope) {
      try {
        const description = await scoped(scope, () =>
          client.workflow.getHandle(workflowId, runId).describe(),
        );
        const history = await scoped(scope, () =>
          connection.workflowService.getWorkflowExecutionHistory({
            namespace,
            execution: { workflowId, runId: description.runId },
            maximumPageSize: 1,
            waitNewEvent: false,
            historyEventFilterType: 1,
            skipArchival: true,
          }),
        );
        const events = history.history?.events;
        const first = events?.[0];
        const started = first?.workflowExecutionStartedEventAttributes;
        const payloads = started?.input?.payloads;
        const payload = payloads?.[0];
        if (
          !events ||
          events.length < 1 ||
          events.length > 32 ||
          String(first?.eventId) !== '1' ||
          first?.eventType !== 1 ||
          started?.workflowType?.name !== description.type ||
          started?.taskQueue?.name !== description.taskQueue ||
          !payloads ||
          payloads.length !== 1 ||
          !payload ||
          !(payload.data instanceof Uint8Array) ||
          payload.data.byteLength > 16_384 ||
          Object.keys(payload.metadata ?? {}).length !== 1 ||
          Buffer.from(payload.metadata?.['encoding'] ?? []).toString('utf8') !== 'json/plain'
        )
          return fail('conflict');
        let inputDigest: string;
        try {
          inputDigest = actualInputDigest(defaultPayloadConverter.fromPayload(payload));
        } catch {
          return fail('conflict');
        }
        const statusNames: Readonly<Record<number, string>> = {
          2: 'COMPLETED',
          3: 'FAILED',
          4: 'CANCELLED',
          5: 'TERMINATED',
          7: 'TIMED_OUT',
        };
        const terminal = description.status && statusNames[description.status.code];
        return {
          workflowId: description.workflowId,
          runId: description.runId,
          type: description.type,
          taskQueue: description.taskQueue,
          inputDigest,
          ...(terminal && terminal === description.status.name ? { terminalStatus: terminal } : {}),
          ...(description.status?.code === 1 && description.status.name === 'RUNNING'
            ? { running: true as const }
            : {}),
          ...(description.memo ? { memo: description.memo } : {}),
        };
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return;
        throw error;
      }
    },
    async cancel(workflowId: string, runId: string, scope: TemporalHandoffScope) {
      await scoped(scope, () => client.workflow.getHandle(workflowId, runId).cancel());
    },
    async start(request: TemporalStartRequest, scope: TemporalHandoffScope) {
      const handle = await scoped(scope, () =>
        client.workflow.start(WORKFLOW, {
          workflowId: request.workflowId,
          taskQueue: request.taskQueue,
          args: [request.input],
          memo: request.memo,
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowIdConflictPolicy: 'FAIL',
          workflowExecutionTimeout: 120_000,
        }),
      );
      return handle.firstExecutionRunId;
    },
    close: () => connection.close(),
  });
}

/** Local synthetic profile only; production Cloud authentication/payload policy is not implied. */
export async function openTemporalHandoff(
  options: { address: string; namespace: string; rpcTimeoutMs?: number },
  signal?: AbortSignal,
): Promise<TemporalHandoffClient> {
  const { address, namespace } = options;
  const timeoutMs = options.rpcTimeoutMs ?? 10_000;
  const match = /^(?:127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/.exec(address);
  if (
    !match ||
    Number(match[1]) > 65535 ||
    !LABEL.test(namespace) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 10_000
  )
    return fail('conflict');
  if (signal?.aborted) return fail('cancelled');
  let connection: Connection | undefined;
  try {
    connection = await Connection.connect({
      address,
      connectTimeout: timeoutMs,
      interceptors: [],
      channelArgs: {
        'grpc.max_receive_message_length': 131_072,
        'grpc.max_send_message_length': 131_072,
      },
    });
    if (signal?.aborted) return fail('cancelled');
    const client = new Client({ connection, namespace });
    return createTemporalHandoffClient(
      createSdkTemporalHandoffPort(client, connection, namespace),
      {
        timeoutMs,
      },
    );
  } catch (error) {
    await connection?.close().catch(() => {});
    if (signal?.aborted) return fail('cancelled');
    if (error instanceof TemporalHandoffError) throw error;
    return fail('unavailable');
  }
}
