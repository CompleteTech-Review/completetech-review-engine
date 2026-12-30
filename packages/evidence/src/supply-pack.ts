import { indexChangedLines } from './changed-lines.js';
import { EvidenceRuntimeError } from './runtime.js';
import { NormalizationError } from './sarif.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackPorts,
  type ToolPackRequest,
} from './tool-pack-runner.js';

const toolIds = new Set(['osv-scanner', 'trivy-filesystem']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const version = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const configRef = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

type Selection = Pick<ToolPackRequest, 'toolId' | 'version' | 'configurationRef' | 'binding'>;
export interface SupplyPackRequest extends Pick<
  ToolPackRequest,
  'pack' | 'snapshot' | 'expiresAt' | 'changedFiles'
> {
  readonly tools: readonly Selection[];
}

type Report = Awaited<ReturnType<typeof runToolPackReport>>;
export type SupplyPackOutcome =
  | ({ readonly toolId: string; readonly status: 'succeeded' } & Report)
  | {
      readonly toolId: string;
      readonly status: 'failed';
      readonly reason: ToolPackRunnerError['reason'] | 'ingestion_failed';
    };

/** Validate a scanner pack request without dispatching any ports. */
export function validateSupplyPackRequest(input: SupplyPackRequest): void {
  const packTools = input.pack?.tools;
  const snapshot = input.snapshot;
  if (
    input.pack?.schemaVersion !== 1 ||
    !packTools ||
    typeof packTools !== 'object' ||
    Array.isArray(packTools) ||
    !snapshot ||
    typeof snapshot !== 'object' ||
    !uuid.test(snapshot.tenantId) ||
    !uuid.test(snapshot.reviewRunId) ||
    !sha.test(snapshot.headSha) ||
    !uuid.test(snapshot.snapshotId) ||
    !hash.test(snapshot.contentHash) ||
    !Array.isArray(input.tools) ||
    input.tools.length === 0 ||
    input.tools.length > toolIds.size
  ) {
    throw new ToolPackRunnerError('invalid');
  }
  const seenToolIds = new Set<string>();
  const seenArtifactIds = new Set<string>();
  for (let i = 0; i < input.tools.length; i++) {
    if (!Object.hasOwn(input.tools, i)) throw new ToolPackRunnerError('invalid');
    const selection = input.tools[i];
    if (!selection || typeof selection !== 'object') throw new ToolPackRunnerError('invalid');
    const { toolId, version: selectedVersion, configurationRef, binding } = selection;
    const declaration =
      typeof toolId === 'string' && Object.hasOwn(packTools, toolId)
        ? packTools[toolId]
        : undefined;
    if (
      typeof toolId !== 'string' ||
      !toolIds.has(toolId) ||
      seenToolIds.has(toolId) ||
      !declaration ||
      declaration.normalizer !== 'sarif' ||
      typeof selectedVersion !== 'string' ||
      selectedVersion.length > 64 ||
      !version.test(selectedVersion) ||
      declaration.version !== selectedVersion ||
      typeof configurationRef !== 'string' ||
      !configRef.test(configurationRef) ||
      !binding ||
      typeof binding !== 'object' ||
      !uuid.test(binding.tenantId) ||
      !uuid.test(binding.reviewRunId) ||
      !uuid.test(binding.artifactId) ||
      !sha.test(binding.headSha) ||
      binding.tenantId !== snapshot.tenantId ||
      binding.reviewRunId !== snapshot.reviewRunId ||
      binding.headSha !== snapshot.headSha ||
      seenArtifactIds.has(binding.artifactId)
    ) {
      throw new ToolPackRunnerError('invalid');
    }
    seenToolIds.add(toolId);
    seenArtifactIds.add(binding.artifactId);
  }
}

/** The caller supplies an authorized validated pack, snapshot, configurations and distinct artifact bindings. */
export async function runSupplyPackReports(
  request: SupplyPackRequest,
  ports: ToolPackPorts,
  signal?: AbortSignal,
): Promise<SupplyPackOutcome[]> {
  // Capture all inputs before any executor can mutate caller-owned objects.
  const input = structuredClone(request);
  validateSupplyPackRequest(input);
  try {
    indexChangedLines(input.changedFiles);
  } catch (error) {
    if (!(error instanceof NormalizationError) || error.reason !== 'invalid_changed_lines')
      throw error;
    return input.tools.map(({ toolId }) => ({ toolId, status: 'failed', reason: 'invalid' }));
  }
  if (signal?.aborted) {
    return input.tools.map(({ toolId }) => ({ toolId, status: 'failed', reason: 'cancelled' }));
  }
  return Promise.all(
    input.tools.map(async (selection) => {
      const { toolId } = selection;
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
            signal?.aborted ||
            (error instanceof EvidenceRuntimeError && error.reason === 'cancelled')
              ? 'cancelled'
              : error instanceof ToolPackRunnerError
                ? error.reason
                : 'ingestion_failed',
        };
      }
    }),
  );
}
