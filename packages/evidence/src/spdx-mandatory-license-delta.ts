import {
  compareSpdxExpressionGroupings,
  type CanonicalSpdxNode,
  type SpdxExpressionGroupingInput,
} from './spdx-expression-grouping.js';

export const SPDX_MANDATORY_LICENSE_DELTA_VERSION = '1.0.0';

export interface SpdxMandatoryLicenseChange {
  readonly name: string;
  readonly version: string;
  readonly beforeMandatory: readonly string[];
  readonly afterMandatory: readonly string[];
  readonly newlyMandatory: readonly string[];
}

// Only the bounded canonicalizer supplies nodes. Identifiers cannot contain spaces,
// so a WITH pair has a unique spelling distinct from either identifier.
function mandatoryAtoms(node: CanonicalSpdxNode): Set<string> {
  if (node.type === 'license') return new Set([node.id]);
  if (node.type === 'with') return new Set([`${node.license} WITH ${node.exception}`]);

  // Canonical AND and OR groups always have at least two operands. Each subtree
  // owns its set, so the first operand can accumulate the union or intersection.
  return node.operands.map(mandatoryAtoms).reduce((atoms, next) => {
    if (node.type === 'and') {
      for (const atom of next) atoms.add(atom);
    } else {
      for (const atom of atoms) if (!next.has(atom)) atoms.delete(atom);
    }
    return atoms;
  });
}

/** Reports structural additions shared by every alternative of a retained package. */
export function compareSpdxMandatoryLicenseDelta({
  before = null,
  after = null,
}: SpdxExpressionGroupingInput) {
  const grouped = compareSpdxExpressionGroupings({ before, after });
  const changes: SpdxMandatoryLicenseChange[] = [];

  // Equal canonical trees necessarily have equal mandatory sets.
  for (const change of grouped.changes) {
    const previous = mandatoryAtoms(change.before.tree);
    const afterMandatory = [...mandatoryAtoms(change.after.tree)].sort();
    const newlyMandatory = afterMandatory.filter((atom) => !previous.has(atom));
    if (newlyMandatory.length === 0) continue;

    changes.push({
      name: change.name,
      version: change.version,
      beforeMandatory: [...previous].sort(),
      afterMandatory,
      newlyMandatory,
    });
  }

  return {
    validatorVersion: SPDX_MANDATORY_LICENSE_DELTA_VERSION,
    status: grouped.status,
    evidenceLevel: grouped.evidenceLevel,
    changes,
    unmatchedCount: grouped.summary.unmatchedCount,
    inconclusive: grouped.inconclusive.map(({ name, version, diagnostics }) => ({
      name,
      version,
      diagnostics: diagnostics.map(({ code, side }) => ({ code, side })),
    })),
    diagnostics: grouped.diagnostics,
  };
}
