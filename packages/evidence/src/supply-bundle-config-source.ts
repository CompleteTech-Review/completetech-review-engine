import {
  runSupplySnapshotBundle,
  SupplySnapshotBundleError,
  type SupplyPackOutcome,
  type SupplySnapshotBundlePorts,
  type SupplySnapshotBundleRequest,
  type SupplySnapshotSbomOutcome,
} from './supply-snapshot.js';
import type { SupplySbomExecutionInput, SupplySbomIdentity } from './supply-sbom.js';
import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';
import type { ToolPackExecution, ToolPackPorts } from './tool-pack-runner.js';

export type SelectedConfigSource = Readonly<{
  source: 'repository' | 'platform';
  configurationRef: string;
}>;

type ReportTool = Omit<
  SupplySnapshotBundleRequest['reports']['tools'][number],
  'configurationRef'
> & {
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
};

type SbomIdentityConfig = Omit<SupplySbomIdentity, 'configurationRef'> & {
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
};

export interface SupplySnapshotBundleConfigRequest {
  readonly repositoryIdentity: ToolConfigSelectionInput['snapshot'];
  readonly reports: Omit<SupplySnapshotBundleRequest['reports'], 'tools'> & {
    readonly tools: readonly ReportTool[];
  };
  readonly sbom: SbomIdentityConfig;
}

export interface SupplySnapshotBundleConfigPorts {
  readonly reports: Omit<ToolPackPorts, 'execute'> & {
    /** Resolve the reference only in this explicitly selected namespace. */
    execute(
      input: ToolPackExecution & { readonly configuration: SelectedConfigSource },
      signal?: AbortSignal,
    ): ReturnType<ToolPackPorts['execute']>;
  };
  readonly sbom: Omit<SupplySnapshotBundlePorts['sbom'], 'execute'> & {
    /** Resolve the Syft reference only in this explicitly selected namespace. */
    execute(
      input: SupplySbomExecutionInput & { readonly configuration: SelectedConfigSource },
      signal?: AbortSignal,
    ): ReturnType<SupplySnapshotBundlePorts['sbom']['execute']>;
  };
}

export type SupplySnapshotBundleConfigOutcome =
  | {
      readonly status: 'unavailable';
      readonly reason:
        'repository_identity_unknown' | 'repository_config_invalid' | 'platform_config_unavailable';
    }
  | {
      readonly status: 'complete';
      readonly reports: readonly (SupplyPackOutcome & {
        readonly configuration: SelectedConfigSource;
      })[];
      readonly sbom: SupplySnapshotSbomOutcome & {
        readonly configuration: SelectedConfigSource;
      };
    };

function selectOne(
  snapshot: ToolConfigSelectionInput['snapshot'],
  entry: { readonly repositoryConfigRef?: string; readonly platformConfigRef?: string } | undefined,
) {
  return selectToolConfigSource({
    snapshot,
    ...(entry?.repositoryConfigRef === undefined
      ? {}
      : { repositoryConfigRef: entry.repositoryConfigRef }),
    ...(entry?.platformConfigRef === undefined
      ? {}
      : { platformConfigRef: entry.platformConfigRef }),
  });
}

/**
 * Resolves the configuration source for every report tool and Syft before any
 * executor runs, then delegates validation and execution to runSupplySnapshotBundle.
 */
export async function runSupplySnapshotBundleWithConfigSource(
  request: SupplySnapshotBundleConfigRequest,
  ports: SupplySnapshotBundleConfigPorts,
  signal?: AbortSignal,
): Promise<SupplySnapshotBundleConfigOutcome> {
  let input: SupplySnapshotBundleConfigRequest;
  try {
    input = structuredClone(request);
  } catch {
    throw new SupplySnapshotBundleError('invalid_request');
  }

  const tools = Array.isArray(input?.reports?.tools) ? input.reports.tools : [];
  const reportConfigurations: SelectedConfigSource[] = [];
  for (const tool of tools) {
    const selected = selectOne(input.repositoryIdentity, tool);
    if (selected.status === 'unavailable') return selected;
    reportConfigurations.push(
      Object.freeze({ source: selected.source, configurationRef: selected.configurationRef }),
    );
  }

  const selectedSbom = selectOne(input.repositoryIdentity, input?.sbom);
  if (selectedSbom.status === 'unavailable') return selectedSbom;
  const sbomConfiguration: SelectedConfigSource = Object.freeze({
    source: selectedSbom.source,
    configurationRef: selectedSbom.configurationRef,
  });

  const {
    repositoryConfigRef: _sbomRepoRef,
    platformConfigRef: _sbomPlatRef,
    ...sbomBase
  } = input.sbom;

  const bundleResult = await runSupplySnapshotBundle(
    {
      reports: {
        pack: input.reports.pack,
        snapshot: input.reports.snapshot,
        expiresAt: input.reports.expiresAt,
        changedFiles: input.reports.changedFiles,
        tools: tools.map((tool, index) => {
          const { repositoryConfigRef: _repoRef, platformConfigRef: _platRef, ...toolBase } = tool;
          return {
            ...toolBase,
            configurationRef: reportConfigurations[index]!.configurationRef,
          };
        }),
      },
      sbom: {
        ...sbomBase,
        configurationRef: sbomConfiguration.configurationRef,
      },
    },
    {
      reports: {
        ingest: ports.reports.ingest,
        execute: (execution, abort) => {
          const index = tools.findIndex((tool) => tool.toolId === execution.toolId);
          return ports.reports.execute(
            Object.freeze({ ...execution, configuration: reportConfigurations[index]! }),
            abort,
          );
        },
      },
      sbom: {
        store: ports.sbom.store,
        execute: (execution, abort) =>
          ports.sbom.execute(
            Object.freeze({ ...execution, configuration: sbomConfiguration }),
            abort,
          ),
      },
    },
    signal,
  );

  return {
    status: 'complete',
    reports: bundleResult.reports.map((outcome, index) => ({
      ...outcome,
      configuration: reportConfigurations[index]!,
    })),
    sbom: {
      ...bundleResult.sbom,
      configuration: sbomConfiguration,
    },
  };
}
