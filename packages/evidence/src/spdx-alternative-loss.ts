import {
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
  type LicenseTree,
} from './license-expression-normalization.js';

/** Offline structural comparison of normalized SPDX alternatives. */
export const SPDX_ALTERNATIVE_LOSS_VERSION = '1.0.0';
const MAX_ALTERNATIVES = 256;
const MAX_OUTPUT_ATOMS = 4_096;

export interface SpdxAlternativeInventory {
  readonly observations: LicenseNormalizationInput['observations'];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: LicenseNormalizationInput['provenance'];
}
export interface SpdxAlternativeLossInput {
  readonly before?: SpdxAlternativeInventory | null;
  readonly after?: SpdxAlternativeInventory | null;
}
export interface SpdxAlternative {
  readonly atoms: readonly string[];
}
export interface SpdxAlternativeLoss {
  readonly name: string;
  readonly version: string;
  readonly before: readonly SpdxAlternative[];
  readonly after: readonly SpdxAlternative[];
  readonly lostAlternatives: readonly (readonly string[])[];
  readonly retainedAlternatives: readonly (readonly string[])[];
}
export type SpdxAlternativeDiagnostic =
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
    }
  | { readonly code: 'alternative-limit'; readonly side: 'before' | 'after' };
export interface SpdxAlternativeInconclusive {
  readonly name: string;
  readonly version: string;
  readonly diagnostics: readonly SpdxAlternativeDiagnostic[];
}
export interface SpdxAlternativeLossResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly provenance: {
    readonly before?: LicenseNormalizationInput['provenance'];
    readonly after?: LicenseNormalizationInput['provenance'];
  };
  readonly losses: readonly SpdxAlternativeLoss[];
  readonly inconclusive: readonly SpdxAlternativeInconclusive[];
  readonly diagnostics: readonly {
    readonly code: 'missing-inventory';
    readonly side: 'before' | 'after';
  }[];
  readonly summary: {
    readonly comparedCount: number;
    readonly changedCount: number;
    readonly unchangedCount: number;
    readonly inconclusiveCount: number;
    readonly unmatchedCount: number;
  };
}

type State =
  | {
      readonly kind: 'valid';
      readonly name: string;
      readonly version: string;
      readonly alternatives: readonly (readonly string[])[];
    }
  | {
      readonly kind: 'invalid';
      readonly name: string;
      readonly version: string;
      readonly diagnostic: SpdxAlternativeDiagnostic;
    };

function cmp(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
function key(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}
function altKey(atoms: readonly string[]): string {
  return JSON.stringify(atoms);
}
function subset(a: readonly string[], b: ReadonlySet<string>): boolean {
  return a.every((atom) => b.has(atom));
}

function minimal(
  alternatives: readonly (readonly string[])[],
): readonly (readonly string[])[] | undefined {
  const unique = new Map<string, readonly string[]>();
  for (const atoms of alternatives) unique.set(altKey(atoms), atoms);
  const ordered = [...unique.values()].sort(
    (a, b) => a.length - b.length || cmp(altKey(a), altKey(b)),
  );
  const result: (readonly string[])[] = [];
  for (const atoms of ordered) {
    if (result.some((existing) => subset(existing, new Set(atoms)))) continue;
    result.push(atoms);
    if (result.length > MAX_ALTERNATIVES) return undefined;
  }
  return result.sort((a, b) => cmp(altKey(a), altKey(b)));
}

function alternatives(root: LicenseTree): readonly (readonly string[])[] | undefined {
  const values = new Map<LicenseTree, readonly (readonly string[])[]>();
  const stack: { node: LicenseTree; visited: boolean }[] = [{ node: root, visited: false }];
  while (stack.length) {
    const frame = stack.pop()!;
    const node = frame.node;
    if (!frame.visited && (node.type === 'and' || node.type === 'or')) {
      stack.push(
        { node, visited: true },
        { node: node.right, visited: false },
        { node: node.left, visited: false },
      );
      continue;
    }
    if (node.type === 'license' || node.type === 'with') {
      const atom =
        node.type === 'license'
          ? node.id
          : `${node.license.type === 'license' ? node.license.id : ''} WITH ${node.exception}`;
      values.set(node, [[atom]]);
      continue;
    }
    const left = values.get(node.left)!;
    const right = values.get(node.right)!;
    if (node.type === 'or') {
      const result = minimal([...left, ...right]);
      if (!result) return undefined;
      values.set(node, result);
    } else {
      if (left.length * right.length > MAX_ALTERNATIVES * 4) return undefined;
      const products: string[][] = [];
      for (const a of left)
        for (const b of right) {
          const merged = [...new Set([...a, ...b])].sort(cmp);
          products.push(merged);
        }
      const result = minimal(products);
      if (!result) return undefined;
      values.set(node, result);
    }
  }
  return values.get(root);
}

function index(inventory: SpdxAlternativeInventory, side: 'before' | 'after'): Map<string, State> {
  const normalized = normalizeLicenseObservations({
    observations: inventory.observations,
    knownLicenses: inventory.knownLicenses,
    knownExceptions: inventory.knownExceptions,
    provenance: inventory.provenance,
  });
  const result = new Map<string, State>();
  for (const pkg of normalized.packages) {
    let state: State;
    if (pkg.status === 'unsupported' || !pkg.tree) {
      state = {
        kind: 'invalid',
        name: pkg.name,
        version: pkg.version,
        diagnostic: { code: 'unsupported-expression', side, expression: pkg.expression },
      };
    } else if (pkg.status === 'unknown') {
      state = {
        kind: 'invalid',
        name: pkg.name,
        version: pkg.version,
        diagnostic: {
          code: 'unknown-identifier',
          side,
          diagnostics: pkg.diagnostics.filter(
            (d): d is { code: 'unknown-license' | 'unknown-exception'; identifier: string } =>
              d.code === 'unknown-license' || d.code === 'unknown-exception',
          ),
        },
      };
    } else {
      const sets = alternatives(pkg.tree);
      const atomCount = sets?.reduce((n, atoms) => n + atoms.length, 0) ?? MAX_OUTPUT_ATOMS + 1;
      state =
        sets && atomCount <= MAX_OUTPUT_ATOMS
          ? { kind: 'valid', name: pkg.name, version: pkg.version, alternatives: sets }
          : {
              kind: 'invalid',
              name: pkg.name,
              version: pkg.version,
              diagnostic: { code: 'alternative-limit', side },
            };
    }
    const id = key(pkg.name, pkg.version);
    const previous = result.get(id);
    if (!previous) result.set(id, state);
    else if (
      previous.kind === 'valid' &&
      state.kind === 'valid' &&
      altKey(previous.alternatives.flat()) === altKey(state.alternatives.flat())
    )
      continue;
    else
      result.set(id, {
        kind: 'invalid',
        name: pkg.name,
        version: pkg.version,
        diagnostic: { code: 'ambiguous-observation', side },
      });
  }
  return result;
}

/** Identifies previously available minimal choices absent from a new expression. */
export function compareSpdxAlternativeLoss(
  input: SpdxAlternativeLossInput,
): SpdxAlternativeLossResult {
  const missing: { code: 'missing-inventory'; side: 'before' | 'after' }[] = [];
  if (!input?.before) missing.push({ code: 'missing-inventory', side: 'before' });
  if (!input?.after) missing.push({ code: 'missing-inventory', side: 'after' });
  const emptySummary = {
    comparedCount: 0,
    changedCount: 0,
    unchangedCount: 0,
    inconclusiveCount: 0,
    unmatchedCount: 0,
  };
  if (missing.length)
    return {
      validatorVersion: SPDX_ALTERNATIVE_LOSS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      provenance: {
        ...(input.before ? { before: { ...input.before.provenance } } : {}),
        ...(input.after ? { after: { ...input.after.provenance } } : {}),
      },
      losses: [],
      inconclusive: [],
      diagnostics: missing,
      summary: emptySummary,
    };
  const before = index(input.before!, 'before');
  const after = index(input.after!, 'after');
  const evidenceLevel =
    input.before!.provenance.origin !== 'executed' || input.after!.provenance.origin !== 'executed'
      ? 'model_inferred'
      : 'static_tool';
  const losses: SpdxAlternativeLoss[] = [];
  const inconclusive: SpdxAlternativeInconclusive[] = [];
  let unchangedCount = 0;
  let unmatchedCount = 0;
  for (const [id, old] of before) {
    const current = after.get(id);
    if (!current) {
      unmatchedCount++;
      continue;
    }
    if (old.kind === 'invalid' || current.kind === 'invalid') {
      inconclusive.push({
        name: old.name,
        version: old.version,
        diagnostics: [
          ...(old.kind === 'invalid' ? [old.diagnostic] : []),
          ...(current.kind === 'invalid' ? [current.diagnostic] : []),
        ],
      });
      continue;
    }
    const lost = old.alternatives.filter(
      (oldSet) => !current.alternatives.some((newSet) => subset(newSet, new Set(oldSet))),
    );
    if (!lost.length) unchangedCount++;
    else
      losses.push({
        name: old.name,
        version: old.version,
        before: old.alternatives.map((atoms) => ({ atoms })),
        after: current.alternatives.map((atoms) => ({ atoms })),
        lostAlternatives: lost,
        retainedAlternatives: old.alternatives.filter((atoms) => !lost.includes(atoms)),
      });
  }
  for (const id of after.keys()) if (!before.has(id)) unmatchedCount++;
  losses.sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
  inconclusive.sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
  const summary = {
    comparedCount: losses.length + unchangedCount + inconclusive.length,
    changedCount: losses.length,
    unchangedCount,
    inconclusiveCount: inconclusive.length,
    unmatchedCount,
  };
  return {
    validatorVersion: SPDX_ALTERNATIVE_LOSS_VERSION,
    status: inconclusive.length ? 'inconclusive' : 'compared',
    evidenceLevel,
    provenance: { before: { ...input.before!.provenance }, after: { ...input.after!.provenance } },
    losses,
    inconclusive,
    diagnostics: [],
    summary,
  };
}
