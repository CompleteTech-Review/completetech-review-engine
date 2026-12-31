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

function validBudgets(value: ToolPackBudgets): boolean {
  return Object.values(value).every((amount) => Number.isSafeInteger(amount) && amount > 0);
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
    budgets: Object.freeze({ ...budgets }),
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
  const running = Promise.resolve().then(() => {
    if (signal.aborted) throw new Error('Tool pack execution cancelled');
    return session.run(signal);
  });
  void running.catch(() => undefined);
  return Promise.race([running, cancelled]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

/** Create a ToolPackPorts.execute adapter. The backend remains an offline injected dependency. */
export function createOfflineToolPackExecutor({
  backend,
  budgets,
}: OfflineToolPackExecutorOptions): ToolPackPorts['execute'] {
  if (!validBudgets(budgets))
    throw new TypeError('Tool pack budgets must be positive safe integers');
  return async (input, signal) => {
    const request = makeRequest(input, budgets);
    let session: SandboxPackSession | undefined;
    try {
      session = await backend.acquire(request, signal);
      if (signal?.aborted) throw new Error('Tool pack execution cancelled');
      if (!confirmed(session, request))
        throw new Error('Sandbox isolation or snapshot binding was not confirmed');
      return await runUntilAbort(session, signal);
    } finally {
      if (session) await session.dispose();
    }
  };
}
