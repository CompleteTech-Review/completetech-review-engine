import { indexChangedLines, type ChangedFile } from './changed-lines.js';
import { COVERAGE_MAX_BYTES } from './coverage.js';
import { TOOL_JSON_MAX_BYTES } from './json-normalizer.js';
import { JUNIT_MAX_BYTES } from './junit.js';
import { SARIF_MAX_BYTES } from './sarif.js';
import type { EvidenceRuntime } from './runtime.js';
import type { AdmittedToolSnapshot } from './tool-pack-types.js';

export type { AdmittedToolSnapshot } from './tool-pack-types.js';

type Format = 'sarif' | 'junit' | 'lcov' | 'cobertura-xml' | 'eslint-json' | 'vitest-json';
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type Binding = IngestInput['binding'];

/** A pack already validated against schemas/tool-pack.v1.schema.json. */
export interface ValidatedToolPack {
  readonly schemaVersion: 1;
  readonly tools: Readonly<
    Record<string, { readonly version: string; readonly normalizer: Format }>
  >;
}
export interface ToolPackRequest {
  readonly pack: ValidatedToolPack;
  readonly toolId: string;
  readonly version: string;
  /** Trusted opaque configuration identifier, resolved only by the executor. */
  readonly configurationRef: string;
  readonly snapshot: AdmittedToolSnapshot;
  readonly binding: Binding;
  readonly expiresAt: string;
  readonly changedFiles: readonly ChangedFile[];
}
export interface ToolPackExecution {
  readonly toolId: string;
  readonly version: string;
  readonly configurationRef: string;
  readonly snapshot: AdmittedToolSnapshot;
  readonly maxReportBytes: number;
}
export interface ToolPackPorts {
  /** A trusted executor binds its output to this invocation and enforces the byte limit. */
  execute(
    input: ToolPackExecution,
    signal?: AbortSignal,
  ): Promise<
    | {
        readonly status: 'succeeded';
        readonly report: Uint8Array;
        /** Trusted absolute checkout path for this invocation, independent of report content. */
        readonly repositoryRoot?: string;
      }
    | { readonly status: 'failed' }
  >;
  ingest: EvidenceRuntime['ingest'];
}
export class ToolPackRunnerError extends Error {
  constructor(readonly reason: 'invalid' | 'cancelled' | 'execution_failed' | 'invalid_report') {
    super(`Tool pack ${reason}`);
    this.name = 'ToolPackRunnerError';
  }
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const id = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const version = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  'byteOffset',
)!.get!;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  'byteLength',
)!.get!;
const limits: Record<Format, number> = {
  sarif: SARIF_MAX_BYTES,
  junit: JUNIT_MAX_BYTES,
  lcov: COVERAGE_MAX_BYTES,
  'cobertura-xml': COVERAGE_MAX_BYTES,
  'eslint-json': TOOL_JSON_MAX_BYTES,
  'vitest-json': TOOL_JSON_MAX_BYTES,
};
const isFormat = (value: unknown): value is Format =>
  typeof value === 'string' && Object.hasOwn(limits, value);

/** Caller supplies admitted bindings, validated pack, trusted configuration and execution authority. */
export async function runToolPackReport(
  request: ToolPackRequest,
  ports: ToolPackPorts,
  signal?: AbortSignal,
) {
  const check = () => {
    if (signal?.aborted) throw new ToolPackRunnerError('cancelled');
  };
  check();
  // Capture scalar inputs once before validation and changed-files traversal.
  const {
    pack,
    toolId,
    version: selectedVersion,
    configurationRef,
    binding,
    snapshot,
    expiresAt,
    changedFiles: rawChangedFiles,
  } = request;
  const schemaVersion = pack?.schemaVersion;
  const tools = pack?.tools;
  const declaration =
    typeof toolId === 'string' && tools && Object.hasOwn(tools, toolId) ? tools[toolId] : undefined;
  const declaredVersion = declaration?.version;
  const format = declaration?.normalizer;
  const bindingTenantId = binding?.tenantId;
  const bindingReviewRunId = binding?.reviewRunId;
  const bindingArtifactId = binding?.artifactId;
  const bindingHeadSha = binding?.headSha;
  const snapshotTenantId = snapshot?.tenantId;
  const snapshotReviewRunId = snapshot?.reviewRunId;
  const snapshotHeadSha = snapshot?.headSha;
  const snapshotId = snapshot?.snapshotId;
  const snapshotContentHash = snapshot?.contentHash;
  if (
    schemaVersion !== 1 ||
    typeof toolId !== 'string' ||
    toolId.length > 64 ||
    !id.test(toolId) ||
    !declaration ||
    typeof selectedVersion !== 'string' ||
    selectedVersion.length > 64 ||
    !version.test(selectedVersion) ||
    declaredVersion !== selectedVersion ||
    !isFormat(format) ||
    (format === 'eslint-json' && toolId !== 'eslint') ||
    (format === 'vitest-json' && toolId !== 'vitest') ||
    typeof configurationRef !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(configurationRef) ||
    !binding ||
    !snapshot ||
    typeof bindingTenantId !== 'string' ||
    typeof bindingReviewRunId !== 'string' ||
    typeof bindingArtifactId !== 'string' ||
    typeof bindingHeadSha !== 'string' ||
    typeof snapshotTenantId !== 'string' ||
    typeof snapshotReviewRunId !== 'string' ||
    typeof snapshotHeadSha !== 'string' ||
    typeof snapshotId !== 'string' ||
    typeof snapshotContentHash !== 'string' ||
    !uuid.test(bindingTenantId) ||
    !uuid.test(bindingReviewRunId) ||
    !uuid.test(bindingArtifactId) ||
    !sha.test(bindingHeadSha) ||
    snapshotTenantId !== bindingTenantId ||
    snapshotReviewRunId !== bindingReviewRunId ||
    snapshotHeadSha !== bindingHeadSha ||
    !uuid.test(snapshotId) ||
    !hash.test(snapshotContentHash)
  )
    throw new ToolPackRunnerError('invalid');
  const maxReportBytes = limits[format];
  // Snapshot all mutable inputs before yielding to the executor.
  const admitted = Object.freeze({
    tenantId: snapshotTenantId,
    reviewRunId: snapshotReviewRunId,
    headSha: snapshotHeadSha,
    snapshotId,
    contentHash: snapshotContentHash,
  });
  const artifact = {
    tenantId: bindingTenantId,
    reviewRunId: bindingReviewRunId,
    artifactId: bindingArtifactId,
    headSha: bindingHeadSha,
  };
  const changedFiles = [...indexChangedLines(rawChangedFiles)].map(([path, lines]) => ({
    path,
    lines: lines.map(({ start, end }) => ({ start, end })),
  }));
  const receipt = Object.freeze({
    toolId,
    version: selectedVersion,
    normalizer: format,
    configurationRef,
    snapshot: admitted,
  });
  let result: Awaited<ReturnType<ToolPackPorts['execute']>>;
  try {
    result = await ports.execute(
      Object.freeze({
        toolId,
        version: selectedVersion,
        configurationRef,
        snapshot: admitted,
        maxReportBytes,
      }),
      signal,
    );
  } catch {
    check();
    throw new ToolPackRunnerError('execution_failed');
  }
  check();
  if (!result || result.status !== 'succeeded') throw new ToolPackRunnerError('execution_failed');
  let report: Uint8Array;
  let bytes: Uint8Array;
  try {
    report = result.report;
    if (!(report instanceof Uint8Array)) throw new ToolPackRunnerError('invalid_report');
    const buffer = typedArrayBuffer.call(report) as ArrayBufferLike;
    const byteOffset = typedArrayByteOffset.call(report) as number;
    const byteLength = typedArrayByteLength.call(report) as number;
    if (byteLength === 0 || byteLength > maxReportBytes)
      throw new ToolPackRunnerError('invalid_report');
    bytes = new Uint8Array(buffer, byteOffset, byteLength).slice();
  } catch {
    throw new ToolPackRunnerError('invalid_report');
  }
  const provenance = { toolName: toolId, toolVersion: selectedVersion, tier: 0 as const };
  const common = { binding: artifact, expiresAt, provenance, toolPack: receipt };
  const { repositoryRoot } = result;
  const pathOptions = repositoryRoot === undefined ? {} : { repositoryRoot };
  const input: IngestInput =
    format === 'sarif'
      ? { ...common, sarif: bytes }
      : format === 'junit'
        ? { ...common, report: { kind: 'junit', bytes, changedFiles, options: pathOptions } }
        : format === 'lcov' || format === 'cobertura-xml'
          ? {
              ...common,
              report: {
                kind: 'coverage',
                bytes,
                changedFiles,
                options: { ...pathOptions, format },
              },
            }
          : {
              ...common,
              report: {
                kind: 'tool-json',
                bytes,
                changedFiles,
                options: { ...pathOptions, format, origin: 'executed' },
              },
            };
  check();
  const evidence = await ports.ingest(input, signal);
  check();
  return { receipt, evidence };
}
