import {
  compareArchitectureTransitiveImpact,
  type ArchitectureDependencyImpact,
} from './architecture-transitive-impact.js';
import { projectCargoWorkspaceGraph, type CargoMetadataInput } from './cargo-workspace-graph.js';

/** Compares decoded Cargo metadata only; this adapter never invokes Cargo. */
export const CARGO_IMPACT_PATHS_VERSION = '1.0.0';

export type CargoImpactMetadata = CargoMetadataInput;

export type CargoImpactDiagnostic =
  | {
      readonly code: 'incomplete_graph';
      readonly snapshot: 'base' | 'head';
      readonly reason: string;
    }
  | { readonly code: 'unknown_target_member'; readonly memberId: string }
  | { readonly code: 'module_identity_changed'; readonly memberId: string }
  | { readonly code: 'unknown_changed_member'; readonly memberId: string };

export interface CargoImpactPathsResult {
  readonly validatorVersion: typeof CARGO_IMPACT_PATHS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly target: string | null;
  readonly dependencies: readonly ArchitectureDependencyImpact[];
  readonly diagnostics: readonly CargoImpactDiagnostic[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function memberLabels(input: CargoMetadataInput): Map<string, string> {
  const packages = new Map(input.packages.map((entry) => [entry.id, entry.name]));
  return new Map(
    input.workspace_members.flatMap((id) => {
      const label = packages.get(id);
      return label === undefined ? [] : [[id, label] as const];
    }),
  );
}

/** Finds retained workspace members that newly reach the selected Cargo member. */
export function compareCargoImpactPaths(input: {
  readonly targetMemberId: string;
  readonly base: CargoImpactMetadata;
  readonly head: CargoImpactMetadata;
  readonly changedMemberIds?: readonly string[];
}): CargoImpactPathsResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.targetMemberId !== 'string' ||
    input.targetMemberId.length === 0
  )
    throw new Error('invalid cargo impact input');
  const changed = input.changedMemberIds ?? [];
  if (
    !Array.isArray(changed) ||
    changed.length > 1000 ||
    changed.some((id) => typeof id !== 'string' || id.length === 0)
  )
    throw new Error('invalid cargo impact input');

  const base = projectCargoWorkspaceGraph(input.base);
  const head = projectCargoWorkspaceGraph(input.head);
  const diagnostics: CargoImpactDiagnostic[] = [];
  for (const [snapshot, graph] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const reason of graph.incompleteReasons)
      diagnostics.push({ code: 'incomplete_graph', snapshot, reason });
  }

  const baseLabels = memberLabels(input.base);
  const headLabels = memberLabels(input.head);
  const targetBefore = baseLabels.get(input.targetMemberId);
  const targetAfter = headLabels.get(input.targetMemberId);
  if (targetBefore === undefined || targetAfter === undefined) {
    diagnostics.push({ code: 'unknown_target_member', memberId: input.targetMemberId });
  } else if (targetBefore !== targetAfter) {
    diagnostics.push({ code: 'module_identity_changed', memberId: input.targetMemberId });
  }

  const knownIds = new Set([...baseLabels.keys(), ...headLabels.keys()]);
  for (const id of [...new Set(changed)].sort(compare))
    if (!knownIds.has(id)) diagnostics.push({ code: 'unknown_changed_member', memberId: id });

  const retainedIds = [...baseLabels.keys()].filter((id) => headLabels.has(id)).sort(compare);
  for (const id of retainedIds)
    if (baseLabels.get(id) !== headLabels.get(id))
      diagnostics.push({ code: 'module_identity_changed', memberId: id });

  const baseIdsByLabel = new Map([...baseLabels].map(([id, label]) => [label, id]));
  for (const [id, label] of [...headLabels].sort(([a], [b]) => compare(a, b))) {
    const previousId = baseIdsByLabel.get(label);
    if (previousId !== undefined && previousId !== id)
      diagnostics.push({ code: 'module_identity_changed', memberId: id });
  }

  const identityBroken = diagnostics.some(
    (item) => item.code === 'unknown_target_member' || item.code === 'module_identity_changed',
  );
  const complete = base.complete && head.complete && !identityBroken;
  const target = targetAfter ?? null;
  const impact =
    complete && target !== null
      ? compareArchitectureTransitiveImpact({ target, base: base.modules, head: head.modules })
      : null;

  const uniqueDiagnostics = [
    ...new Map(diagnostics.map((item) => [JSON.stringify(item), item])).values(),
  ];
  uniqueDiagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('snapshot' in a ? a.snapshot : '', 'snapshot' in b ? b.snapshot : '') ||
      compare('memberId' in a ? a.memberId : '', 'memberId' in b ? b.memberId : '') ||
      compare('reason' in a ? a.reason : '', 'reason' in b ? b.reason : ''),
  );
  return {
    validatorVersion: CARGO_IMPACT_PATHS_VERSION,
    evidenceCeiling: 'static_tool',
    complete,
    target,
    dependencies: impact?.dependencies ?? [],
    diagnostics: uniqueDiagnostics,
  };
}
