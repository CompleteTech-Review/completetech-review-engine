import {
  runPipelinePackReports,
  type PipelinePackOutcome,
  type PipelinePackRequest,
} from './pipeline-pack.js';
import {
  selectToolConfigSource,
  type ToolConfigSelection,
  type ToolConfigSelectionInput,
} from './tool-config-source.js';
import type { ToolPackPorts } from './tool-pack-runner.js';
import { ToolPackRunnerError } from './tool-pack-runner.js';

const toolIds = new Set(['actionlint', 'zizmor', 'hadolint']);

type PipelineToolSelection = Omit<PipelinePackRequest['tools'][number], 'configurationRef'> & {
  readonly repositoryIdentity: ToolConfigSelectionInput['snapshot'];
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
};

export interface PipelinePackConfigRequest extends Omit<PipelinePackRequest, 'tools'> {
  readonly tools: readonly PipelineToolSelection[];
}

export type PipelinePackConfigOutcome =
  | {
      readonly toolId: string;
      readonly status: 'unavailable';
      readonly configuration: Extract<ToolConfigSelection, { status: 'unavailable' }>;
    }
  | (PipelinePackOutcome & {
      readonly configuration: Extract<ToolConfigSelection, { status: 'selected' }>;
    });

/** Selects trusted per-tool configuration before invoking the low-level report runner. */
export async function runPipelinePackReportsWithConfig(
  request: PipelinePackConfigRequest,
  ports: ToolPackPorts,
  signal?: AbortSignal,
): Promise<PipelinePackConfigOutcome[]> {
  const input = structuredClone(request);
  if (
    !Array.isArray(input.tools) ||
    input.tools.length === 0 ||
    input.tools.length > toolIds.size ||
    Array.from(input.tools).some((tool) => !tool || !toolIds.has(tool.toolId)) ||
    new Set(input.tools.map((tool) => tool.toolId)).size !== input.tools.length ||
    Array.from(input.tools).some((tool) => !tool.binding) ||
    new Set(input.tools.map((tool) => tool.binding.artifactId)).size !== input.tools.length
  ) {
    throw new ToolPackRunnerError('invalid');
  }
  const selections = input.tools.map((tool) => ({
    toolId: tool.toolId,
    configuration: selectToolConfigSource({
      snapshot: tool.repositoryIdentity,
      ...(tool.repositoryConfigRef === undefined
        ? {}
        : { repositoryConfigRef: tool.repositoryConfigRef }),
      ...(tool.platformConfigRef === undefined
        ? {}
        : { platformConfigRef: tool.platformConfigRef }),
    }),
  }));
  const selected = selections.filter(
    (
      item,
    ): item is typeof item & {
      configuration: Extract<ToolConfigSelection, { status: 'selected' }>;
    } => item.configuration.status === 'selected',
  );
  const reports = selected.length
    ? await runPipelinePackReports(
        {
          pack: input.pack,
          snapshot: input.snapshot,
          expiresAt: input.expiresAt,
          changedFiles: input.changedFiles,
          tools: selected.map(({ toolId, configuration }) => {
            const requestTool = input.tools.find((item) => item.toolId === toolId)!;
            return {
              toolId,
              version: requestTool.version,
              configurationRef: configuration.configurationRef,
              binding: requestTool.binding,
            };
          }),
        },
        ports,
        signal,
      )
    : [];
  const reportByTool = new Map(reports.map((report) => [report.toolId, report]));
  return selections.map(({ toolId, configuration }) => {
    if (configuration.status === 'unavailable')
      return { toolId, status: 'unavailable', configuration };
    return { ...reportByTool.get(toolId)!, configuration };
  });
}
