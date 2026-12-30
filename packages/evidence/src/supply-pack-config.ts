import {
  runSupplyPackReports,
  type SupplyPackOutcome,
  type SupplyPackRequest,
} from './supply-pack.js';
import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';
import type { ToolPackExecution, ToolPackPorts } from './tool-pack-runner.js';

type Tool = Omit<SupplyPackRequest['tools'][number], 'configurationRef'> & {
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
};
type Configuration = Readonly<{ source: 'repository' | 'platform'; configurationRef: string }>;
export interface SupplyPackConfigRequest extends Omit<SupplyPackRequest, 'tools'> {
  readonly repositoryIdentity: ToolConfigSelectionInput['snapshot'];
  readonly tools: readonly Tool[];
}
export interface SupplyPackConfigPorts extends Omit<ToolPackPorts, 'execute'> {
  /** Resolve the reference only in this explicitly selected namespace. */
  execute(
    input: ToolPackExecution & { readonly configuration: Configuration },
    signal?: AbortSignal,
  ): ReturnType<ToolPackPorts['execute']>;
}
export type SupplyPackConfigOutcome =
  | {
      readonly status: 'unavailable';
      readonly reason:
        'repository_identity_unknown' | 'repository_config_invalid' | 'platform_config_unavailable';
    }
  | {
      readonly status: 'complete';
      readonly outcomes: readonly (SupplyPackOutcome & { readonly configuration: Configuration })[];
    };

/** Resolves every tool's reference source before dispatching any report. */
export async function runSupplyPackReportsWithConfigSource(
  request: SupplyPackConfigRequest,
  ports: SupplyPackConfigPorts,
  signal?: AbortSignal,
): Promise<SupplyPackConfigOutcome> {
  const input = structuredClone(request);
  const configurations: Configuration[] = [];
  for (const tool of input.tools ?? []) {
    const selected = selectToolConfigSource({
      snapshot: input.repositoryIdentity,
      ...(tool.repositoryConfigRef === undefined
        ? {}
        : { repositoryConfigRef: tool.repositoryConfigRef }),
      ...(tool.platformConfigRef === undefined
        ? {}
        : { platformConfigRef: tool.platformConfigRef }),
    });
    if (selected.status === 'unavailable') return selected;
    configurations.push(
      Object.freeze({ source: selected.source, configurationRef: selected.configurationRef }),
    );
  }
  const outcomes = await runSupplyPackReports(
    {
      pack: input.pack,
      snapshot: input.snapshot,
      expiresAt: input.expiresAt,
      changedFiles: input.changedFiles,
      tools: input.tools.map((tool, index) => ({
        ...tool,
        configurationRef: configurations[index]!.configurationRef,
      })),
    },
    {
      ingest: ports.ingest,
      execute: (execution, abort) => {
        const index = input.tools.findIndex((tool) => tool.toolId === execution.toolId);
        return ports.execute(
          Object.freeze({ ...execution, configuration: configurations[index]! }),
          abort,
        );
      },
    },
    signal,
  );
  return {
    status: 'complete',
    outcomes: outcomes.map((outcome, index) => ({
      ...outcome,
      configuration: configurations[index]!,
    })),
  };
}
