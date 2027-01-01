import { compareArchitectureTransitiveImpact } from './architecture-transitive-impact.js';
import { normalizeGoImportRevision, type GoImportRevision } from './go-import-graph.js';

type ArchitectureImpact = ReturnType<typeof compareArchitectureTransitiveImpact>;

export type GoPackageImpactResult =
  | (ArchitectureImpact & { readonly status: 'complete' })
  | {
      readonly status: 'inconclusive';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
      readonly evidenceCeiling: 'static_tool';
    };

function inconclusive(): GoPackageImpactResult {
  return {
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
    evidenceCeiling: 'static_tool',
  };
}

/** Compares bounded decoded Go inventories for new callers of an explicit target. */
export function compareGoPackageImpact(input: {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
  readonly target: string;
}): GoPackageImpactResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return inconclusive();
  const base = normalizeGoImportRevision(input.base);
  const head = normalizeGoImportRevision(input.head);
  if (!base || !head) return inconclusive();
  try {
    return {
      status: 'complete',
      ...compareArchitectureTransitiveImpact({ target: input.target, base, head }),
    };
  } catch {
    return inconclusive();
  }
}
