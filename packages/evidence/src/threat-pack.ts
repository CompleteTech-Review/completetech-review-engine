import { indexChangedLines } from './changed-lines.js';
import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackRequest,
  type ToolPackPorts,
  type ToolPackExecution,
} from './tool-pack-runner.js';

type Tool = 'semgrep' | 'gitleaks';
type Selection = { readonly source: 'platform' | 'repository'; readonly configurationRef: string };
type Binding = ToolPackRequest['binding'];
type Success = Awaited<ReturnType<typeof runToolPackReport>> & { readonly status: 'succeeded' };
type Failure = {
  readonly status: 'failed';
  readonly reason:
    'cancelled' | 'execution_failed' | 'invalid_report' | 'invalid' | 'ingestion_failed';
};
type Report = Success | Failure;
export interface ThreatPackRequest {
  readonly pack: ToolPackRequest['pack'];
  readonly versions: Readonly<Record<Tool, string>>;
  readonly snapshot: ToolPackRequest['snapshot'];
  readonly repositoryIdentity: ToolConfigSelectionInput['snapshot'];
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
  readonly bindings: Readonly<Record<Tool, Binding>>;
  readonly expiresAt: string;
  readonly changedFiles: ToolPackRequest['changedFiles'];
}
export interface ThreatPackPorts {
  /** Resolve the reference only within the supplied source namespace. */
  execute(
    input: ToolPackExecution & { readonly configuration: Selection },
    signal?: AbortSignal,
  ): ReturnType<ToolPackPorts['execute']>;
  ingest: ToolPackPorts['ingest'];
}
export type ThreatPackResult =
  | {
      readonly status: 'unavailable';
      readonly reason:
        | 'cancelled'
        | 'invalid_pack'
        | 'invalid_binding'
        | 'repository_identity_unknown'
        | 'repository_config_invalid'
        | 'platform_config_unavailable';
    }
  | {
      readonly status: 'complete';
      readonly configuration: Selection;
      readonly reports: Readonly<Record<Tool, Success>>;
    }
  | {
      readonly status: 'partial';
      readonly configuration: Selection;
      readonly reports: Readonly<Record<Tool, Report>>;
    };

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const version = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const tools: readonly Tool[] = ['semgrep', 'gitleaks'];

/** Composes trusted admission, configuration selection, and the report runner. */
export async function runThreatPack(
  request: ThreatPackRequest,
  ports: ThreatPackPorts,
  signal?: AbortSignal,
): Promise<ThreatPackResult> {
  if (signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const selected = selectToolConfigSource({
    snapshot: request.repositoryIdentity,
    ...(request.repositoryConfigRef === undefined
      ? {}
      : { repositoryConfigRef: request.repositoryConfigRef }),
    ...(request.platformConfigRef === undefined
      ? {}
      : { platformConfigRef: request.platformConfigRef }),
  });
  if (selected.status === 'unavailable') return selected;
  const configuration = Object.freeze({
    source: selected.source,
    configurationRef: selected.configurationRef,
  });
  const declarations = request.pack?.tools;
  if (
    request.pack?.schemaVersion !== 1 ||
    !declarations ||
    tools.some((tool) => {
      const declaration = Object.hasOwn(declarations, tool) ? declarations[tool] : undefined;
      const pin = request.versions?.[tool];
      return (
        !declaration ||
        typeof pin !== 'string' ||
        pin.length > 64 ||
        !version.test(pin) ||
        declaration.version !== pin ||
        declaration.normalizer !== 'sarif'
      );
    })
  )
    return { status: 'unavailable', reason: 'invalid_pack' };
  const snapshot = { ...request.snapshot };
  const bindings = {
    semgrep: { ...request.bindings?.semgrep },
    gitleaks: { ...request.bindings?.gitleaks },
  };
  if (
    !uuid.test(snapshot.tenantId) ||
    !uuid.test(snapshot.reviewRunId) ||
    !/^[a-f0-9]{40}$/u.test(snapshot.headSha) ||
    !uuid.test(snapshot.snapshotId) ||
    !/^[a-f0-9]{64}$/u.test(snapshot.contentHash) ||
    tools.some((tool) => {
      const binding = bindings[tool];
      return (
        !uuid.test(binding.tenantId) ||
        !uuid.test(binding.reviewRunId) ||
        !uuid.test(binding.artifactId) ||
        binding.tenantId !== snapshot.tenantId ||
        binding.reviewRunId !== snapshot.reviewRunId ||
        binding.headSha !== snapshot.headSha
      );
    }) ||
    bindings.semgrep.artifactId === bindings.gitleaks.artifactId
  )
    return { status: 'unavailable', reason: 'invalid_binding' };
  let changedFiles: ToolPackRequest['changedFiles'];
  try {
    changedFiles = [...indexChangedLines(request.changedFiles)].map(([path, lines]) => ({
      path,
      lines: lines.map((line) => ({ ...line })),
    }));
  } catch {
    return { status: 'unavailable', reason: 'invalid_binding' };
  }
  const pack = {
    schemaVersion: 1 as const,
    tools: {
      semgrep: { version: request.versions.semgrep, normalizer: 'sarif' as const },
      gitleaks: { version: request.versions.gitleaks, normalizer: 'sarif' as const },
    },
  };
  const expiresAt = request.expiresAt;
  const reports = {} as Record<Tool, Report>;
  for (const toolId of tools) {
    try {
      const result = await runToolPackReport(
        {
          pack,
          toolId,
          version: pack.tools[toolId].version,
          configurationRef: configuration.configurationRef,
          snapshot,
          binding: bindings[toolId],
          expiresAt,
          changedFiles,
        },
        {
          execute: (input, abort) =>
            ports.execute(Object.freeze({ ...input, configuration }), abort),
          ingest: ports.ingest,
        },
        signal,
      );
      reports[toolId] = { status: 'succeeded', ...result };
    } catch (error) {
      reports[toolId] = {
        status: 'failed',
        reason:
          error instanceof ToolPackRunnerError
            ? error.reason
            : signal?.aborted
              ? 'cancelled'
              : 'ingestion_failed',
      };
    }
  }
  if (reports.semgrep.status === 'succeeded' && reports.gitleaks.status === 'succeeded')
    return {
      status: 'complete',
      configuration,
      reports: { semgrep: reports.semgrep, gitleaks: reports.gitleaks },
    };
  return { status: 'partial', configuration, reports };
}
