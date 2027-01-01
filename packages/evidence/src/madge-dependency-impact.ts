import {
  compareArchitectureTransitiveImpact,
  type ArchitectureDependencyImpact,
} from './architecture-transitive-impact.js';
import type { MadgeImportSnapshot } from './madge-import-graph.js';

const REVISION_PATTERN = /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/;
const TOOL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9@.+_-]*$/;

export interface MadgeDependencyImpactInput {
  readonly target: string;
  readonly base: MadgeImportSnapshot;
  readonly head: MadgeImportSnapshot;
  readonly expected: {
    readonly baseRevision: string;
    readonly headRevision: string;
    readonly toolVersion: string;
  };
}

export interface MadgeDependencyImpact {
  readonly validatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly target: string;
  readonly sourceRevisions: {
    readonly base: string;
    readonly head: string;
  };
  readonly dependencies: readonly ArchitectureDependencyImpact[];
}

const invalid = (): never => {
  throw new Error('invalid Madge dependency impact input');
};

/** Verifies pinned decoded snapshots before running the normalized impact algorithm. */
export function compareMadgeDependencyImpact(
  input: MadgeDependencyImpactInput,
): MadgeDependencyImpact {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { base, head, expected } = input;
  if (
    !expected ||
    typeof expected !== 'object' ||
    Array.isArray(expected) ||
    typeof expected.baseRevision !== 'string' ||
    !REVISION_PATTERN.test(expected.baseRevision) ||
    typeof expected.headRevision !== 'string' ||
    !REVISION_PATTERN.test(expected.headRevision) ||
    typeof expected.toolVersion !== 'string' ||
    expected.toolVersion.length > 128 ||
    expected.toolVersion.trim() !== expected.toolVersion ||
    !TOOL_VERSION_PATTERN.test(expected.toolVersion)
  )
    return invalid();

  for (const [snapshot, revision] of [
    [base, expected.baseRevision],
    [head, expected.headRevision],
  ] as const) {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      snapshot.source !== 'static_tool' ||
      snapshot.revision !== revision ||
      snapshot.toolVersion !== expected.toolVersion ||
      !Array.isArray(snapshot.modules)
    )
      return invalid();
  }

  const impact = compareArchitectureTransitiveImpact({
    target: input.target,
    base: base.modules,
    head: head.modules,
  });
  return {
    validatorVersion: impact.validatorVersion,
    evidenceCeiling: impact.evidenceCeiling,
    target: impact.target,
    sourceRevisions: { base: base.revision, head: head.revision },
    dependencies: impact.dependencies,
  };
}
