import {
  compareImportCycles,
  type IMPORT_CYCLE_DELTA_VERSION,
  type ImportCycle,
} from './import-cycle-delta.js';
import { normalizeMadgeImportGraph, type MadgeImportSnapshotInput } from './madge-import-graph.js';

export const MADGE_CYCLE_EVIDENCE_VERSION = '1.0.0';

export interface MadgeCycleEvidenceInput {
  /** Decoded Madge snapshot for the expected base revision. */
  readonly base: MadgeImportSnapshotInput;
  /** Decoded Madge snapshot for the expected head revision. */
  readonly head: MadgeImportSnapshotInput;
  /** Trusted full Git object ID expected for the base snapshot. */
  readonly expectedBaseRevision: string;
  /** Trusted full Git object ID expected for the head snapshot. */
  readonly expectedHeadRevision: string;
  /** Pinned Madge version required for both snapshots. */
  readonly expectedToolVersion: string;
}

export interface MadgeCycleEvidenceResult {
  readonly adapterVersion: typeof MADGE_CYCLE_EVIDENCE_VERSION;
  readonly validatorVersion: typeof IMPORT_CYCLE_DELTA_VERSION;
  readonly source: 'static_tool';
  readonly evidenceCeiling: 'static_tool';
  readonly toolVersion: string;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly baseModuleCount: number;
  readonly headModuleCount: number;
  readonly newCycles: readonly ImportCycle[];
  readonly existingCycles: readonly ImportCycle[];
}

function validPinnedToolVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) &&
    /^[A-Za-z0-9][A-Za-z0-9@.+_-]*$/.test(value)
  );
}

function validRevision(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(value);
}

/**
 * Connects decoded Madge import-graph normalization and cycle comparison in one
 * offline ArchGuard path. It does not invoke Madge, install dependencies, or
 * authenticate that the caller executed the stated tool.
 */
export function compareMadgeCycleEvidence(
  input: MadgeCycleEvidenceInput,
): MadgeCycleEvidenceResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validRevision(input.expectedBaseRevision) ||
    !validRevision(input.expectedHeadRevision) ||
    !validPinnedToolVersion(input.expectedToolVersion)
  ) {
    throw new Error('invalid Madge cycle evidence input');
  }

  const base = normalizeMadgeImportGraph(input.base);
  const head = normalizeMadgeImportGraph(input.head);

  if (
    base.toolVersion !== input.expectedToolVersion ||
    head.toolVersion !== input.expectedToolVersion
  ) {
    throw new Error('Madge tool version mismatch');
  }
  if (
    base.revision !== input.expectedBaseRevision ||
    head.revision !== input.expectedHeadRevision
  ) {
    throw new Error('Madge revision binding mismatch');
  }

  const comparison = compareImportCycles({ base: base.modules, head: head.modules });
  const newCycles = comparison.cycles.filter((cycle) => cycle.status === 'new');
  const existingCycles = comparison.cycles.filter((cycle) => cycle.status === 'existing');

  return {
    adapterVersion: MADGE_CYCLE_EVIDENCE_VERSION,
    validatorVersion: comparison.validatorVersion,
    source: base.source,
    evidenceCeiling: comparison.evidenceCeiling,
    toolVersion: input.expectedToolVersion,
    baseRevision: base.revision,
    headRevision: head.revision,
    baseModuleCount: base.modules.length,
    headModuleCount: head.modules.length,
    newCycles,
    existingCycles,
  };
}
