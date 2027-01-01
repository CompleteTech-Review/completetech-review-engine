import {
  createCachedToolPackExecutor,
  type TrustedToolPackDigests,
} from './cached-pack-executor.js';
import { runToolPackReport, type ToolPackPorts, type ToolPackRequest } from './tool-pack-runner.js';
import type { ToolResultKey, ToolResultStore } from './tool-result-cache.js';

export interface DeferredCachedToolPackReportOptions {
  readonly store: ToolResultStore;
  /** Resolves trusted effective-configuration and admitted-blob digests for this execution. */
  readonly resolveDigests: (
    input: Parameters<ToolPackPorts['execute']>[0],
  ) => TrustedToolPackDigests;
  readonly execute: ToolPackPorts['execute'];
  readonly ingest: ToolPackPorts['ingest'];
}

/** Ingests through the ordinary runner and admits miss bytes only after that ingestion succeeds. */
export async function runCachedToolPackReport(
  request: ToolPackRequest,
  { store, resolveDigests, execute, ingest }: DeferredCachedToolPackReportOptions,
  signal?: AbortSignal,
) {
  let staged: { readonly key: ToolResultKey; readonly output: Uint8Array } | undefined;
  const invocationStore: ToolResultStore = {
    get: (key) => store.get(key),
    put: (key, output) => {
      staged = { key: { ...key }, output: Uint8Array.from(output) };
      return true;
    },
  };
  const cachedExecute = createCachedToolPackExecutor({
    store: invocationStore,
    resolveDigests,
    execute,
  });
  const result = await runToolPackReport(request, { execute: cachedExecute, ingest }, signal);
  if (staged !== undefined && !signal?.aborted) {
    try {
      store.put(staged.key, staged.output);
    } catch {
      // Cache admission is best effort after the report has already been ingested.
    }
  }
  return result;
}
