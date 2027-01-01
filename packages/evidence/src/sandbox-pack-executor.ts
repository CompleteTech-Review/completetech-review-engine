import type { ToolPackExecution, ToolPackPorts } from './tool-pack-runner.js';
import {
  resolvePackagePreparation,
  type PackagePreparationInput,
  type PackagePreparationRequest,
  type TrustedPackagePreparationProfile,
} from './sandbox-install-policy.js';

export interface SandboxPackagePreparationBackend {
  prepare(request: PackagePreparationRequest, signal?: AbortSignal): Promise<void>;
}

/** Resolve policy completely before dispatch; refused operations have no backend side effects. */
export function createSandboxPackagePreparationDispatcher(options: {
  readonly backend: SandboxPackagePreparationBackend;
  readonly trustedProfiles: Readonly<Record<string, TrustedPackagePreparationProfile>>;
}) {
  return async (input: PackagePreparationInput, signal?: AbortSignal) => {
    const decision = resolvePackagePreparation(input, options.trustedProfiles);
    if (decision.status === 'refused') return decision;
    if (signal?.aborted) return Object.freeze({ status: 'cancelled' as const });
    await options.backend.prepare(decision.request, signal);
    return decision;
  };
}

export interface ToolPackBudgets {
  readonly cpuMillis: number;
  readonly memoryBytes: number;
  readonly filesystemBytes: number;
  readonly timeMillis: number;
}

/** The complete, deliberately narrow request sent to an isolation backend. */
export interface SandboxPackRequest {
  readonly tool: { readonly id: string; readonly version: string };
  readonly configurationRef: string;
  readonly snapshot: {
    readonly snapshotId: string;
    readonly contentHash: string;
    readonly tenantId: string;
    readonly reviewRunId: string;
    readonly headSha: string;
    readonly access: 'read-only';
  };
  readonly scratch: { readonly access: 'read-write'; readonly fresh: true };
  readonly maxReportBytes: number;
  readonly budgets: ToolPackBudgets;
  readonly egress: 'proxy-only';
}

export interface SandboxPackSession {
  readonly isolation: 'microvm' | 'gvisor';
  readonly snapshotBinding: { readonly snapshotId: string; readonly contentHash: string };
  run(signal?: AbortSignal): ReturnType<ToolPackPorts['execute']>;
  dispose(): Promise<void>;
}

export interface SandboxPackBackend {
  acquire(request: SandboxPackRequest, signal?: AbortSignal): Promise<SandboxPackSession>;
}

export interface OfflineToolPackExecutorOptions {
  readonly backend: SandboxPackBackend;
  readonly budgets: ToolPackBudgets;
}

const budgetKeys = ['cpuMillis', 'memoryBytes', 'filesystemBytes', 'timeMillis'] as const;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  'byteOffset',
)!.get!;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  'byteLength',
)!.get!;

function captureBudgets(value: ToolPackBudgets): ToolPackBudgets {
  if (
    value === null ||
    typeof value !== 'object' ||
    Reflect.ownKeys(value).length !== budgetKeys.length ||
    budgetKeys.some((key) => !Object.hasOwn(value, key))
  )
    throw new TypeError('Tool pack budgets must define exactly four positive safe integers');

  const captured = {
    cpuMillis: value.cpuMillis,
    memoryBytes: value.memoryBytes,
    filesystemBytes: value.filesystemBytes,
    timeMillis: value.timeMillis,
  };
  if (budgetKeys.some((key) => !Number.isSafeInteger(captured[key]) || captured[key] <= 0))
    throw new TypeError('Tool pack budgets must define exactly four positive safe integers');
  return Object.freeze(captured);
}

function makeRequest(input: ToolPackExecution, budgets: ToolPackBudgets): SandboxPackRequest {
  return Object.freeze({
    tool: Object.freeze({ id: input.toolId, version: input.version }),
    configurationRef: input.configurationRef,
    snapshot: Object.freeze({
      snapshotId: input.snapshot.snapshotId,
      contentHash: input.snapshot.contentHash,
      tenantId: input.snapshot.tenantId,
      reviewRunId: input.snapshot.reviewRunId,
      headSha: input.snapshot.headSha,
      access: 'read-only' as const,
    }),
    scratch: Object.freeze({ access: 'read-write' as const, fresh: true as const }),
    maxReportBytes: input.maxReportBytes,
    budgets,
    egress: 'proxy-only' as const,
  });
}

function confirmed(session: SandboxPackSession, request: SandboxPackRequest): boolean {
  return (
    (session.isolation === 'microvm' || session.isolation === 'gvisor') &&
    session.snapshotBinding?.snapshotId === request.snapshot.snapshotId &&
    session.snapshotBinding?.contentHash === request.snapshot.contentHash
  );
}

function runUntilAbort(session: SandboxPackSession, signal?: AbortSignal) {
  if (!signal) return session.run();
  if (signal.aborted) return Promise.reject(new Error('Tool pack execution cancelled'));
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Tool pack execution cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // Observe late backend rejection after cancellation; its result can never reach the runner.
  let running: ReturnType<SandboxPackSession['run']>;
  try {
    if (signal.aborted) throw new Error('Tool pack execution cancelled');
    running = Promise.resolve(session.run(signal));
  } catch (error) {
    running = Promise.reject(error);
  }
  void running.catch(() => undefined);
  return Promise.race([running, cancelled]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

function acquireUntilAbort(
  backend: SandboxPackBackend,
  request: SandboxPackRequest,
  signal?: AbortSignal,
): Promise<SandboxPackSession> {
  if (!signal) return backend.acquire(request);
  if (signal.aborted) return Promise.reject(new Error('Tool pack execution cancelled'));

  let cancelled = false;
  let onAbort: (() => void) | undefined;
  let acquisition: Promise<SandboxPackSession>;
  try {
    acquisition = Promise.resolve(backend.acquire(request, signal));
  } catch (error) {
    acquisition = Promise.reject(error);
  }
  return new Promise<SandboxPackSession>((resolve, reject) => {
    const finish = (complete: () => void) => {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      complete();
    };
    onAbort = () => {
      cancelled = true;
      finish(() => reject(new Error('Tool pack execution cancelled')));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    // The rejection handler consumes late acquisition failures. A late session is
    // disposed here, after the cancelled caller has already stopped waiting.
    void acquisition.then(
      (session) => {
        if (cancelled) {
          void Promise.resolve()
            .then(() => session.dispose())
            .catch(() => undefined);
          return;
        }
        finish(() => resolve(session));
      },
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function captureReportSnapshot(report: Uint8Array, maxReportBytes: number): Uint8Array {
  const buffer = typedArrayBuffer.call(report) as ArrayBufferLike;
  const byteOffset = typedArrayByteOffset.call(report) as number;
  const byteLength = typedArrayByteLength.call(report) as number;
  if (
    !Number.isSafeInteger(maxReportBytes) ||
    maxReportBytes <= 0 ||
    byteLength === 0 ||
    byteLength > maxReportBytes
  )
    return new Uint8Array(0);
  return new Uint8Array(buffer, byteOffset, byteLength).slice();
}

/** Create a ToolPackPorts.execute adapter. The backend remains an offline injected dependency. */
export function createOfflineToolPackExecutor({
  backend,
  budgets,
}: OfflineToolPackExecutorOptions): ToolPackPorts['execute'] {
  const capturedBudgets = captureBudgets(budgets);
  return async (input, signal) => {
    const request = makeRequest(input, capturedBudgets);
    let session: SandboxPackSession | undefined;
    try {
      session = await acquireUntilAbort(backend, request, signal);
      if (signal?.aborted) throw new Error('Tool pack execution cancelled');
      if (!confirmed(session, request))
        throw new Error('Sandbox isolation or snapshot binding was not confirmed');
      const result = await runUntilAbort(session, signal);
      if (result.status !== 'succeeded') return result;
      const report = result.report;
      if (!(report instanceof Uint8Array)) return result;
      const reportSnapshot = captureReportSnapshot(report, request.maxReportBytes);
      const repositoryRoot = result.repositoryRoot;
      return {
        ...result,
        report: reportSnapshot,
        ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
      };
    } finally {
      if (session) await session.dispose();
    }
  };
}
