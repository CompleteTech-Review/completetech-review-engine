import type { ChangedFile, LineRange } from './changed-lines.js';
import type { EvidenceRuntime } from './runtime.js';
import {
  projectTerraformLintEvidence,
  type TerraformInventoryFile,
} from './terraform-lint-evidence.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackPorts,
  type ToolPackRequest,
} from './tool-pack-runner.js';

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

const MAX_INVENTORY_FILES = 5000;
const MAX_INVENTORY_RANGES = 200_000;

const isTerraformPath = (path: string) => path.endsWith('.tf') || path.endsWith('.tf.json');

export interface TerraformPackReplayInput {
  /** Trusted, version-pinned tool-pack request bound to a single admitted snapshot. */
  readonly request: Omit<ToolPackRequest, 'changedFiles'>;
  /** Changed Terraform inventory for the same snapshot passed to the runner and projector. */
  readonly inventory: readonly TerraformInventoryFile[];
  /** Injected executor and ingestion ports for offline replay. */
  readonly ports: ToolPackPorts;
  /** Optional abort signal propagated through execution and ingestion. */
  readonly signal?: AbortSignal;
}

export interface TerraformPackReplayResult {
  readonly receipt: Awaited<ReturnType<typeof runToolPackReport>>['receipt'];
  readonly evidence: Awaited<ReturnType<typeof runToolPackReport>>['evidence'];
  readonly projection: ReturnType<typeof projectTerraformLintEvidence>;
}

function snapshotInventory(inventory: readonly TerraformInventoryFile[]): {
  readonly inventory: readonly TerraformInventoryFile[];
  readonly changedFiles: readonly ChangedFile[];
} {
  if (!Array.isArray(inventory) || inventory.length > MAX_INVENTORY_FILES) {
    throw new ToolPackRunnerError('invalid');
  }
  const seen = new Set<string>();
  const snappedInventory: TerraformInventoryFile[] = [];
  const changedFiles: ChangedFile[] = [];
  let rangeCount = 0;

  for (let index = 0; index < inventory.length; index++) {
    if (!Object.hasOwn(inventory, index)) {
      throw new ToolPackRunnerError('invalid');
    }
    const file = inventory[index];
    if (
      !file ||
      typeof file.path !== 'string' ||
      !isTerraformPath(file.path) ||
      seen.has(file.path) ||
      !Array.isArray(file.changedRanges)
    ) {
      throw new ToolPackRunnerError('invalid');
    }
    seen.add(file.path);
    rangeCount += file.changedRanges.length;
    if (rangeCount > MAX_INVENTORY_RANGES) {
      throw new ToolPackRunnerError('invalid');
    }
    const ranges: LineRange[] = [];
    for (let r = 0; r < file.changedRanges.length; r++) {
      if (!Object.hasOwn(file.changedRanges, r)) {
        throw new ToolPackRunnerError('invalid');
      }
      const range = file.changedRanges[r];
      if (
        !range ||
        !Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 1 ||
        range.end < range.start
      ) {
        throw new ToolPackRunnerError('invalid');
      }
      ranges.push(Object.freeze({ start: range.start, end: range.end }));
    }
    const frozenRanges = Object.freeze(ranges);
    snappedInventory.push(Object.freeze({ path: file.path, changedRanges: frozenRanges }));
    changedFiles.push(Object.freeze({ path: file.path, lines: frozenRanges }));
  }

  return {
    inventory: Object.freeze(snappedInventory),
    changedFiles: Object.freeze(changedFiles),
  };
}

/**
 * Internal offline composition that passes a trusted pinned TFLint request through
 * `runToolPackReport`, captures the exact SARIF bytes and provenance handed to
 * ingestion, and projects observations with `projectTerraformLintEvidence` only
 * after ingestion succeeds.
 */
export async function replayTerraformPack(
  input: TerraformPackReplayInput,
): Promise<TerraformPackReplayResult> {
  if (input?.signal?.aborted) {
    throw new ToolPackRunnerError('cancelled');
  }
  if (
    !input ||
    !input.request ||
    !input.ports ||
    typeof input.ports.execute !== 'function' ||
    typeof input.ports.ingest !== 'function'
  ) {
    throw new ToolPackRunnerError('invalid');
  }

  const { request, ports, signal } = input;
  const declaration =
    request.pack?.tools && Object.hasOwn(request.pack.tools, request.toolId)
      ? request.pack.tools[request.toolId]
      : undefined;

  if (
    request.pack?.schemaVersion !== 1 ||
    request.toolId !== 'tflint' ||
    !declaration ||
    declaration.normalizer !== 'sarif' ||
    declaration.version !== request.version
  ) {
    throw new ToolPackRunnerError('invalid');
  }

  const snapped = snapshotInventory(input.inventory);

  let captured:
    | {
        readonly sarif: Uint8Array;
        readonly provenance: IngestInput['provenance'];
      }
    | undefined;

  const wrappedIngest: EvidenceRuntime['ingest'] = async (ingestInput, ingestSignal) => {
    if (
      !('sarif' in ingestInput) ||
      !(ingestInput.sarif instanceof Uint8Array) ||
      ingestInput.sarif.byteLength === 0
    ) {
      throw new ToolPackRunnerError('invalid_report');
    }
    captured = {
      sarif: Uint8Array.from(ingestInput.sarif),
      provenance: Object.freeze({
        toolName: ingestInput.provenance.toolName,
        toolVersion: ingestInput.provenance.toolVersion,
        tier: ingestInput.provenance.tier,
      }),
    };
    return ports.ingest(ingestInput, ingestSignal);
  };

  const { receipt, evidence } = await runToolPackReport(
    { ...request, changedFiles: snapped.changedFiles },
    { execute: ports.execute, ingest: wrappedIngest },
    signal,
  );

  if (signal?.aborted) {
    throw new ToolPackRunnerError('cancelled');
  }
  if (!captured) {
    throw new ToolPackRunnerError('invalid_report');
  }

  const projection = projectTerraformLintEvidence({
    sarif: captured.sarif,
    provenance: captured.provenance,
    inventory: snapped.inventory,
  });

  if (signal?.aborted) {
    throw new ToolPackRunnerError('cancelled');
  }

  return { receipt, evidence, projection };
}
