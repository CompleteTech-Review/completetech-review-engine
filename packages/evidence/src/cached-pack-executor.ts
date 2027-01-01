import type { ToolResultStore } from './tool-result-cache.js';
import type { ToolPackExecution, ToolPackPorts } from './tool-pack-runner.js';

export interface TrustedToolPackDigests {
  readonly configDigest: string;
  readonly blobDigest: string;
}

export interface CachedToolPackExecutorOptions {
  readonly store: ToolResultStore;
  /** Resolves trusted effective-configuration and admitted-blob digests for this exact execution. */
  readonly resolveDigests: (input: ToolPackExecution) => TrustedToolPackDigests;
  readonly execute: ToolPackPorts['execute'];
}

/** Internal opt-in cache adapter. Only root-independent report bytes enter the shared store. */
export function createCachedToolPackExecutor({
  store,
  resolveDigests,
  execute,
}: CachedToolPackExecutorOptions): ToolPackPorts['execute'] {
  return async (input, signal) => {
    const check = () => {
      if (signal?.aborted) return true;
      return false;
    };
    if (check()) return { status: 'failed' };

    const digests = resolveDigests(input);
    if (check()) return { status: 'failed' };
    const key = {
      tenantId: input.snapshot.tenantId,
      toolId: input.toolId,
      version: input.version,
      configDigest: digests.configDigest,
      blobDigest: digests.blobDigest,
    };
    const cached = store.get(key);
    if (check()) return { status: 'failed' };
    if (cached !== undefined) return { status: 'succeeded', report: cached };

    const result = await execute(input, signal);
    if (check() || result.status !== 'succeeded')
      return result.status === 'failed' ? result : { status: 'failed' };
    if (
      result.report instanceof Uint8Array &&
      result.report.byteLength > 0 &&
      result.report.byteLength <= input.maxReportBytes &&
      result.repositoryRoot === undefined
    )
      store.put(key, result.report);
    return result;
  };
}
