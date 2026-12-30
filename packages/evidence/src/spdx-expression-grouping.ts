import {
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
  type LicenseTree,
} from './license-expression-normalization.js';

/** Offline comparison of bounded SPDX license expression logical groupings. */
export const SPDX_EXPRESSION_GROUPING_VERSION = '1.0.0';

const MAX_CANONICAL_NODES = 1_024;

export interface SpdxExpressionObservation {
  readonly name: string;
  readonly version: string;
  readonly expression: string;
}

export interface SpdxExpressionInventory {
  readonly observations: readonly SpdxExpressionObservation[];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: LicenseNormalizationInput['provenance'];
}

export interface SpdxExpressionGroupingInput {
  readonly before?: SpdxExpressionInventory | null;
  readonly after?: SpdxExpressionInventory | null;
}

export type CanonicalSpdxNode =
  | { readonly type: 'license'; readonly id: string }
  | { readonly type: 'with'; readonly license: string; readonly exception: string }
  | { readonly type: 'and' | 'or'; readonly operands: readonly CanonicalSpdxNode[] };

export interface CanonicalSpdxExpression {
  readonly expression: string;
  readonly canonical: string;
  readonly tree: CanonicalSpdxNode;
}

export interface SpdxExpressionGroupingChange {
  readonly name: string;
  readonly version: string;
  readonly before: CanonicalSpdxExpression;
  readonly after: CanonicalSpdxExpression;
}

export type SpdxTopLevelDiagnostic = {
  readonly code: 'missing-inventory';
  readonly side: 'before' | 'after';
};

export type SpdxComponentDiagnostic =
  | { readonly code: 'ambiguous-observation'; readonly side: 'before' | 'after' }
  | {
      readonly code: 'unsupported-expression';
      readonly side: 'before' | 'after';
      readonly expression: string;
    }
  | {
      readonly code: 'unknown-identifier';
      readonly side: 'before' | 'after';
      readonly diagnostics: readonly {
        readonly code: 'unknown-license' | 'unknown-exception';
        readonly identifier: string;
      }[];
    };

export interface SpdxInconclusiveComponent {
  readonly name: string;
  readonly version: string;
  readonly diagnostics: readonly SpdxComponentDiagnostic[];
}

export interface SpdxExpressionGroupingSummary {
  readonly comparedCount: number;
  readonly changedCount: number;
  readonly unchangedCount: number;
  readonly inconclusiveCount: number;
  readonly unmatchedCount: number;
}

export interface SpdxExpressionGroupingResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly changes: readonly SpdxExpressionGroupingChange[];
  readonly inconclusive: readonly SpdxInconclusiveComponent[];
  readonly diagnostics: readonly SpdxTopLevelDiagnostic[];
  readonly summary: SpdxExpressionGroupingSummary;
}

interface Canonicalized {
  readonly tree: CanonicalSpdxNode;
  readonly canonical: string;
}

type ComponentState =
  | {
      readonly kind: 'normalized';
      readonly name: string;
      readonly version: string;
      readonly value: CanonicalSpdxExpression;
    }
  | {
      readonly kind: 'inconclusive';
      readonly name: string;
      readonly version: string;
      readonly diagnostic: SpdxComponentDiagnostic;
    };

function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function identityOrder(
  left: { readonly name: string; readonly version: string },
  right: { readonly name: string; readonly version: string },
): number {
  const byName = compareCodeUnits(left.name, right.name);
  if (byName !== 0) return byName;
  return compareCodeUnits(left.version, right.version);
}

function packageKey(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

function renderCanonical(node: CanonicalSpdxNode): string {
  if (node.type === 'license') return node.id;
  if (node.type === 'with') return `${node.license} WITH ${node.exception}`;
  if (node.type === 'and') {
    return node.operands
      .map((operand) => {
        const rendered = renderCanonical(operand);
        return operand.type === 'or' ? `(${rendered})` : rendered;
      })
      .join(' AND ');
  }
  return node.operands.map((operand) => renderCanonical(operand)).join(' OR ');
}

/**
 * Iteratively converts a parsed binary LicenseTree into a flattened, sorted
 * canonical form while preserving WITH attachments and AND/OR distinctions.
 */
function canonicalizeTree(root: LicenseTree): Canonicalized | undefined {
  type Frame =
    | { readonly kind: 'enter'; readonly node: LicenseTree }
    | { readonly kind: 'combine'; readonly operator: 'and' | 'or'; readonly childCount: number };

  const frames: Frame[] = [{ kind: 'enter', node: root }];
  const values: Canonicalized[] = [];
  let nodeCount = 0;

  while (frames.length > 0) {
    const frame = frames.pop()!;
    if (frame.kind === 'enter') {
      const { node } = frame;
      if (node.type === 'license') {
        if (++nodeCount > MAX_CANONICAL_NODES) return undefined;
        values.push({ tree: { type: 'license', id: node.id }, canonical: node.id });
        continue;
      }
      if (node.type === 'with') {
        if (node.license.type !== 'license') return undefined;
        if (++nodeCount > MAX_CANONICAL_NODES) return undefined;
        const canonical = `${node.license.id} WITH ${node.exception}`;
        values.push({
          tree: { type: 'with', license: node.license.id, exception: node.exception },
          canonical,
        });
        continue;
      }

      // Flatten nested associative nodes of the same operator iteratively.
      const operator = node.type;
      const operands: LicenseTree[] = [];
      const expand: LicenseTree[] = [node.right, node.left];
      while (expand.length > 0) {
        const current = expand.pop()!;
        if (current.type === operator) {
          expand.push(current.right, current.left);
        } else {
          operands.push(current);
        }
      }
      if (++nodeCount > MAX_CANONICAL_NODES) return undefined;
      frames.push({ kind: 'combine', operator, childCount: operands.length });
      for (let i = operands.length - 1; i >= 0; i--) {
        frames.push({ kind: 'enter', node: operands[i]! });
      }
      continue;
    }

    const items = values.splice(values.length - frame.childCount, frame.childCount);
    items.sort((left, right) => compareCodeUnits(left.canonical, right.canonical));
    const tree: CanonicalSpdxNode = {
      type: frame.operator,
      operands: items.map((item) => item.tree),
    };
    const canonical = renderCanonical(tree);
    values.push({ tree, canonical });
  }

  return values.length === 1 ? values[0] : undefined;
}

function indexSide(
  inventory: SpdxExpressionInventory,
  side: 'before' | 'after',
): {
  evidenceLevel: 'static_tool' | 'model_inferred';
  components: Map<string, ComponentState>;
} {
  const normalized = normalizeLicenseObservations({
    observations: inventory.observations,
    knownLicenses: inventory.knownLicenses,
    knownExceptions: inventory.knownExceptions,
    provenance: inventory.provenance,
  });

  const components = new Map<string, ComponentState>();

  for (const pkg of normalized.packages) {
    const key = packageKey(pkg.name, pkg.version);
    let candidate: ComponentState;

    if (pkg.status === 'unsupported' || pkg.tree === null) {
      candidate = {
        kind: 'inconclusive',
        name: pkg.name,
        version: pkg.version,
        diagnostic: {
          code: 'unsupported-expression',
          side,
          expression: pkg.expression,
        },
      };
    } else if (pkg.status === 'unknown') {
      const unknownDiagnostics = pkg.diagnostics.filter(
        (
          diagnostic,
        ): diagnostic is {
          readonly code: 'unknown-license' | 'unknown-exception';
          readonly identifier: string;
        } => diagnostic.code === 'unknown-license' || diagnostic.code === 'unknown-exception',
      );
      candidate = {
        kind: 'inconclusive',
        name: pkg.name,
        version: pkg.version,
        diagnostic: {
          code: 'unknown-identifier',
          side,
          diagnostics: unknownDiagnostics,
        },
      };
    } else {
      const canonicalized = canonicalizeTree(pkg.tree);
      if (!canonicalized) {
        candidate = {
          kind: 'inconclusive',
          name: pkg.name,
          version: pkg.version,
          diagnostic: {
            code: 'unsupported-expression',
            side,
            expression: pkg.expression,
          },
        };
      } else {
        candidate = {
          kind: 'normalized',
          name: pkg.name,
          version: pkg.version,
          value: {
            expression: pkg.expression,
            canonical: canonicalized.canonical,
            tree: canonicalized.tree,
          },
        };
      }
    }

    const existing = components.get(key);
    if (!existing) {
      components.set(key, candidate);
      continue;
    }

    if (
      existing.kind === 'normalized' &&
      candidate.kind === 'normalized' &&
      existing.value.canonical === candidate.value.canonical
    ) {
      continue;
    }

    components.set(key, {
      kind: 'inconclusive',
      name: pkg.name,
      version: pkg.version,
      diagnostic: { code: 'ambiguous-observation', side },
    });
  }

  return {
    evidenceLevel: normalized.evidenceLevel,
    components,
  };
}

/**
 * Compares bounded normalized SPDX expressions for the same component identities
 * to identify logical grouping changes that token inventories alone miss.
 */
export function compareSpdxExpressionGroupings(
  input: SpdxExpressionGroupingInput,
): SpdxExpressionGroupingResult {
  const missing: SpdxTopLevelDiagnostic[] = [];
  if (!input?.before) missing.push({ code: 'missing-inventory', side: 'before' });
  if (!input?.after) missing.push({ code: 'missing-inventory', side: 'after' });

  if (missing.length > 0) {
    return {
      validatorVersion: SPDX_EXPRESSION_GROUPING_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      changes: [],
      inconclusive: [],
      diagnostics: missing,
      summary: {
        comparedCount: 0,
        changedCount: 0,
        unchangedCount: 0,
        inconclusiveCount: 0,
        unmatchedCount: 0,
      },
    };
  }

  const beforeSide = indexSide(input.before!, 'before');
  const afterSide = indexSide(input.after!, 'after');

  const evidenceLevel: 'static_tool' | 'model_inferred' =
    beforeSide.evidenceLevel === 'model_inferred' || afterSide.evidenceLevel === 'model_inferred'
      ? 'model_inferred'
      : 'static_tool';

  const changes: SpdxExpressionGroupingChange[] = [];
  const inconclusive: SpdxInconclusiveComponent[] = [];
  let unchangedCount = 0;
  let unmatchedCount = 0;

  for (const [key, beforeEntry] of beforeSide.components) {
    const afterEntry = afterSide.components.get(key);
    if (!afterEntry) {
      unmatchedCount++;
      continue;
    }

    if (beforeEntry.kind === 'inconclusive' || afterEntry.kind === 'inconclusive') {
      const diagnostics: SpdxComponentDiagnostic[] = [];
      if (beforeEntry.kind === 'inconclusive') diagnostics.push(beforeEntry.diagnostic);
      if (afterEntry.kind === 'inconclusive') diagnostics.push(afterEntry.diagnostic);
      inconclusive.push({
        name: beforeEntry.name,
        version: beforeEntry.version,
        diagnostics,
      });
      continue;
    }

    if (beforeEntry.value.canonical !== afterEntry.value.canonical) {
      changes.push({
        name: beforeEntry.name,
        version: beforeEntry.version,
        before: beforeEntry.value,
        after: afterEntry.value,
      });
    } else {
      unchangedCount++;
    }
  }

  for (const key of afterSide.components.keys()) {
    if (!beforeSide.components.has(key)) unmatchedCount++;
  }

  changes.sort(identityOrder);
  inconclusive.sort(identityOrder);

  return {
    validatorVersion: SPDX_EXPRESSION_GROUPING_VERSION,
    status: 'compared',
    evidenceLevel,
    changes,
    inconclusive,
    diagnostics: [],
    summary: {
      comparedCount: changes.length + unchangedCount + inconclusive.length,
      changedCount: changes.length,
      unchangedCount,
      inconclusiveCount: inconclusive.length,
      unmatchedCount,
    },
  };
}
