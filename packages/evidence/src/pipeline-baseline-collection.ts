import {
  readPipelineRunHistoryPages,
  type PipelineRunHistoryPage,
} from './pipeline-history-pages.js';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryProjection,
  type PipelineRunScope,
} from './pipeline-run-history.js';
import {
  runPipelinePackReports,
  type PipelinePackOutcome,
  type PipelinePackRequest,
} from './pipeline-pack.js';
import type { ToolPackPorts } from './tool-pack-runner.js';

export interface PipelineBaselineCollectionRequest {
  /** Caller-authorized repository and head identity for this baseline. */
  readonly scope: PipelineRunScope;
  readonly pack: PipelinePackRequest;
  readonly workflowIds: readonly string[];
  readonly readPage: (cursor: string | null) => Promise<PipelineRunHistoryPage>;
}

export interface PipelineBaselineCollection {
  readonly tools: readonly PipelinePackOutcome[];
  readonly history: PipelineRunHistoryProjection;
}

/** Collects offline pack reports and authorized run history for one admitted head. */
export async function collectPipelineBaseline(
  request: PipelineBaselineCollectionRequest,
  ports: ToolPackPorts,
  signal?: AbortSignal,
): Promise<PipelineBaselineCollection> {
  if (!request || typeof request !== 'object' || typeof request.readPage !== 'function') {
    throw new PipelineRunHistoryError('invalid_input');
  }

  // Snapshot caller-owned report inputs before either asynchronous operation begins.
  const pack = structuredClone(request.pack);
  const scope = { ...request.scope };
  const workflowIds = [...request.workflowIds];
  if (
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId <= 0 ||
    !/^[a-f0-9]{40}$/u.test(scope.headSha) ||
    pack.snapshot.headSha !== scope.headSha ||
    pack.tools.some((tool) => tool.binding.headSha !== scope.headSha)
  ) {
    throw new PipelineRunHistoryError('invalid_scope');
  }

  const [tools, history] = await Promise.all([
    runPipelinePackReports(pack, ports, signal),
    readPipelineRunHistoryPages({ scope, workflowIds, readPage: request.readPage }),
  ]);
  return Object.freeze({ tools: Object.freeze(tools), history });
}
