import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackPorts,
  type ToolPackRequest,
} from './tool-pack-runner.js';

const toolIds = new Set(['actionlint', 'zizmor', 'hadolint']);

type Selection = Pick<ToolPackRequest, 'toolId' | 'version' | 'configurationRef' | 'binding'>;
export interface PipelinePackRequest extends Pick<
  ToolPackRequest,
  'pack' | 'snapshot' | 'expiresAt' | 'changedFiles'
> {
  readonly tools: readonly Selection[];
}

type Report = Awaited<ReturnType<typeof runToolPackReport>>;
export type PipelinePackOutcome =
  | ({ readonly toolId: string; readonly status: 'succeeded' } & Report)
  | {
      readonly toolId: string;
      readonly status: 'failed';
      readonly reason: ToolPackRunnerError['reason'] | 'ingestion_failed';
    };

/** The caller supplies an authorized validated pack, snapshot, configurations and distinct artifact bindings. */
export async function runPipelinePackReports(
  request: PipelinePackRequest,
  ports: ToolPackPorts,
  signal?: AbortSignal,
): Promise<PipelinePackOutcome[]> {
  // Capture all inputs before any executor can mutate caller-owned objects.
  const input = structuredClone(request);
  if (
    !Array.isArray(input.tools) ||
    input.tools.length === 0 ||
    input.tools.length > toolIds.size ||
    input.tools.some((tool) => !tool || !toolIds.has(tool.toolId)) ||
    new Set(input.tools.map((tool) => tool.toolId)).size !== input.tools.length ||
    input.tools.some((tool) => !tool.binding) ||
    new Set(input.tools.map((tool) => tool.binding.artifactId)).size !== input.tools.length
  ) {
    throw new ToolPackRunnerError('invalid');
  }
  return Promise.all(
    input.tools.map(async (selection) => {
      const { toolId } = selection;
      const declaration = Object.hasOwn(input.pack?.tools ?? {}, toolId)
        ? input.pack.tools[toolId]
        : undefined;
      if (!declaration || declaration.normalizer !== 'sarif')
        return { toolId, status: 'failed' as const, reason: 'invalid' as const };
      try {
        const result = await runToolPackReport(
          {
            ...selection,
            pack: input.pack,
            snapshot: input.snapshot,
            expiresAt: input.expiresAt,
            changedFiles: input.changedFiles,
          },
          ports,
          signal,
        );
        return { toolId, status: 'succeeded' as const, ...result };
      } catch (error) {
        return {
          toolId,
          status: 'failed' as const,
          reason:
            error instanceof ToolPackRunnerError ? error.reason : ('ingestion_failed' as const),
        };
      }
    }),
  );
}
