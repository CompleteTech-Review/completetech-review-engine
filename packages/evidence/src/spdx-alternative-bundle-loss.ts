import {
  normalizeLicenseObservations,
  type LicenseTree,
} from './license-expression-normalization.js';
import type {
  SpdxExpressionInventory,
  SpdxTopLevelDiagnostic,
} from './spdx-expression-grouping.js';

/** Offline detection of lost caller-supplied SPDX license choice bundles. */
export const SPDX_ALTERNATIVE_BUNDLE_LOSS_VERSION = '1.0.0';

const MAX_CANDIDATES = 500;
const MAX_CHOICES_PER_CANDIDATE = 500;
const MAX_TOTAL_CHOICES = 10_000;
const MAX_ATOMS_PER_CHOICE = 64;
const MAX_TEXT = 1_024;
const MAX_ID = 256;
const MAX_TOTAL_TEXT = 1_000_000;
const MAX_TREE_NODES = 1_024;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const RESERVED_IDENTIFIERS = new Set(['AND', 'OR', 'WITH', 'NONE', 'NOASSERTION']);

export interface SpdxLicenseAtom {
  readonly license: string;
  readonly exception?: string;
}

export interface SpdxComponentLicenseChoice {
  readonly name: string;
  readonly version: string;
  readonly licenses: readonly SpdxLicenseAtom[];
}

export interface SpdxLicenseBundleCandidate {
  readonly id: string;
  readonly choices: readonly SpdxComponentLicenseChoice[];
}

export interface SpdxAlternativeBundleLossInput {
  readonly before?: SpdxExpressionInventory | null;
  readonly after?: SpdxExpressionInventory | null;
  readonly candidates: readonly SpdxLicenseBundleCandidate[];
}

export interface SpdxComponentIdentity {
  readonly name: string;
  readonly version: string;
}

export interface SpdxLostCandidate {
  readonly id: string;
  readonly failingComponents: readonly SpdxComponentIdentity[];
}

export type SpdxCandidateDiagnostic =
  | {
      readonly code: 'duplicate-choice';
      readonly name: string;
      readonly version: string;
    }
  | {
      readonly code: 'incomplete-assignment' | 'missing-component';
      readonly side: 'before' | 'after';
      readonly name: string;
      readonly version: string;
    }
  | {
      readonly code: 'component-inconclusive';
      readonly side: 'before' | 'after';
      readonly name: string;
      readonly version: string;
      readonly reason: 'ambiguous-observation' | 'unsupported-expression' | 'unknown-identifier';
    }
  | {
      readonly code: 'unknown-identifier';
      readonly side: 'before' | 'after';
      readonly name: string;
      readonly version: string;
      readonly kind: 'unknown-license' | 'unknown-exception';
      readonly identifier: string;
    };

export interface SpdxInconclusiveCandidate {
  readonly id: string;
  readonly diagnostics: readonly SpdxCandidateDiagnostic[];
}

export interface SpdxAlternativeBundleLossSummary {
  readonly candidateCount: number;
  readonly evaluatedCount: number;
  readonly retainedCount: number;
  readonly lostCount: number;
  readonly unaffectedCount: number;
  readonly inconclusiveCount: number;
}

export interface SpdxAlternativeBundleLossResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly lostCandidates: readonly SpdxLostCandidate[];
  readonly inconclusiveCandidates: readonly SpdxInconclusiveCandidate[];
  readonly diagnostics: readonly SpdxTopLevelDiagnostic[];
  readonly summary: SpdxAlternativeBundleLossSummary;
}

type ComponentState =
  | {
      readonly kind: 'normalized';
      readonly name: string;
      readonly version: string;
      readonly tree: LicenseTree;
      readonly fingerprint: string;
    }
  | {
      readonly kind: 'inconclusive';
      readonly name: string;
      readonly version: string;
      readonly reason: 'ambiguous-observation' | 'unsupported-expression' | 'unknown-identifier';
    };

interface IndexedSide {
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly components: Map<string, ComponentState>;
  readonly knownLicenses: Set<string>;
  readonly knownExceptions: Set<string>;
}

interface NormalizedCandidateChoice {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly atoms: readonly SpdxLicenseAtom[];
  readonly selected: Set<string>;
}

interface NormalizedCandidate {
  readonly id: string;
  readonly choices: readonly NormalizedCandidateChoice[];
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function identityOrder(left: SpdxComponentIdentity, right: SpdxComponentIdentity): number {
  const byName = compareCodeUnits(left.name, right.name);
  if (byName !== 0) return byName;
  return compareCodeUnits(left.version, right.version);
}

function diagnosticOrder(left: SpdxCandidateDiagnostic, right: SpdxCandidateDiagnostic): number {
  const byCode = compareCodeUnits(left.code, right.code);
  if (byCode !== 0) return byCode;
  const leftSide = 'side' in left ? left.side : '';
  const rightSide = 'side' in right ? right.side : '';
  const bySide = compareCodeUnits(leftSide, rightSide);
  if (bySide !== 0) return bySide;
  const byIdentity = identityOrder(left, right);
  if (byIdentity !== 0) return byIdentity;
  const leftReason = 'reason' in left ? left.reason : 'kind' in left ? left.kind : '';
  const rightReason = 'reason' in right ? right.reason : 'kind' in right ? right.kind : '';
  const byReason = compareCodeUnits(leftReason, rightReason);
  if (byReason !== 0) return byReason;
  const leftId = 'identifier' in left ? left.identifier : '';
  const rightId = 'identifier' in right ? right.identifier : '';
  return compareCodeUnits(leftId, rightId);
}

function packageKey(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validSpdxId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    IDENTIFIER_PATTERN.test(value) &&
    !RESERVED_IDENTIFIERS.has(value) &&
    !/^LicenseRef-/i.test(value) &&
    !/^DocumentRef-/i.test(value)
  );
}

/**
 * Computes a deterministic canonical fingerprint for a LicenseTree to detect
 * duplicate equivalent observations on the same revision.
 */
function treeFingerprint(root: LicenseTree): string | undefined {
  type Frame =
    | { readonly kind: 'enter'; readonly node: LicenseTree }
    | { readonly kind: 'combine'; readonly operator: 'and' | 'or'; readonly childCount: number };

  const frames: Frame[] = [{ kind: 'enter', node: root }];
  const values: string[] = [];
  let nodeCount = 0;

  while (frames.length > 0) {
    const frame = frames.pop()!;
    if (frame.kind === 'enter') {
      const { node } = frame;
      if (node.type === 'license') {
        if (++nodeCount > MAX_TREE_NODES) return undefined;
        values.push(node.id);
        continue;
      }
      if (node.type === 'with') {
        if (node.license.type !== 'license') return undefined;
        if (++nodeCount > MAX_TREE_NODES) return undefined;
        values.push(`${node.license.id} WITH ${node.exception}`);
        continue;
      }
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
      if (++nodeCount > MAX_TREE_NODES) return undefined;
      frames.push({ kind: 'combine', operator, childCount: operands.length });
      for (let i = operands.length - 1; i >= 0; i--) {
        frames.push({ kind: 'enter', node: operands[i]! });
      }
      continue;
    }
    const items = values.splice(values.length - frame.childCount, frame.childCount);
    items.sort(compareCodeUnits);
    values.push(`(${frame.operator.toUpperCase()} ${items.join(' ')})`);
  }

  return values.length === 1 ? values[0] : undefined;
}

/**
 * Iteratively evaluates whether a set of selected SPDX atoms satisfies a
 * normalized LicenseTree, preserving AND, OR, and WITH semantics.
 */
function satisfiesTree(root: LicenseTree, selected: ReadonlySet<string>): boolean {
  type Frame =
    | { readonly kind: 'enter'; readonly node: LicenseTree }
    | { readonly kind: 'combine'; readonly operator: 'and' | 'or' };

  const frames: Frame[] = [{ kind: 'enter', node: root }];
  const values: boolean[] = [];

  while (frames.length > 0) {
    const frame = frames.pop()!;
    if (frame.kind === 'enter') {
      const { node } = frame;
      if (node.type === 'license') {
        values.push(selected.has(node.id));
        continue;
      }
      if (node.type === 'with') {
        if (node.license.type !== 'license') {
          values.push(false);
          continue;
        }
        values.push(selected.has(`${node.license.id} WITH ${node.exception}`));
        continue;
      }
      frames.push({ kind: 'combine', operator: node.type });
      frames.push({ kind: 'enter', node: node.right });
      frames.push({ kind: 'enter', node: node.left });
      continue;
    }

    const right = values.pop()!;
    const left = values.pop()!;
    values.push(frame.operator === 'and' ? left && right : left || right);
  }

  return values.length === 1 ? values[0]! : false;
}

function indexSide(inventory: SpdxExpressionInventory): IndexedSide {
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
        reason: 'unsupported-expression',
      };
    } else if (pkg.status === 'unknown') {
      candidate = {
        kind: 'inconclusive',
        name: pkg.name,
        version: pkg.version,
        reason: 'unknown-identifier',
      };
    } else {
      const fingerprint = treeFingerprint(pkg.tree);
      if (!fingerprint) {
        candidate = {
          kind: 'inconclusive',
          name: pkg.name,
          version: pkg.version,
          reason: 'unsupported-expression',
        };
      } else {
        candidate = {
          kind: 'normalized',
          name: pkg.name,
          version: pkg.version,
          tree: pkg.tree,
          fingerprint,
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
      existing.fingerprint === candidate.fingerprint
    ) {
      continue;
    }

    components.set(key, {
      kind: 'inconclusive',
      name: pkg.name,
      version: pkg.version,
      reason: 'ambiguous-observation',
    });
  }

  return {
    evidenceLevel: normalized.evidenceLevel,
    components,
    knownLicenses: new Set(inventory.knownLicenses),
    knownExceptions: new Set(inventory.knownExceptions),
  };
}

function validateCandidates(
  candidates: readonly SpdxLicenseBundleCandidate[],
): readonly NormalizedCandidate[] {
  if (!Array.isArray(candidates) || candidates.length > MAX_CANDIDATES) {
    throw new Error('invalid input');
  }

  const seenIds = new Set<string>();
  const normalized: NormalizedCandidate[] = [];
  let totalChoices = 0;
  let totalText = 0;

  for (let i = 0; i < candidates.length; i++) {
    if (!Object.hasOwn(candidates, i)) throw new Error('invalid candidate');
    const candidate = candidates[i];
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      !validText(candidate.id, MAX_ID) ||
      !Array.isArray(candidate.choices) ||
      candidate.choices.length === 0 ||
      candidate.choices.length > MAX_CHOICES_PER_CANDIDATE
    ) {
      throw new Error('invalid candidate');
    }
    if (seenIds.has(candidate.id)) throw new Error('duplicate candidate id');
    seenIds.add(candidate.id);
    totalText += candidate.id.length;
    totalChoices += candidate.choices.length;
    if (totalChoices > MAX_TOTAL_CHOICES || totalText > MAX_TOTAL_TEXT) {
      throw new Error('resource limit');
    }

    const choices: NormalizedCandidateChoice[] = [];
    for (let j = 0; j < candidate.choices.length; j++) {
      if (!Object.hasOwn(candidate.choices, j)) throw new Error('invalid choice');
      const entry = candidate.choices[j];
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        !validText(entry.name, MAX_TEXT) ||
        !validText(entry.version, MAX_TEXT) ||
        !Array.isArray(entry.licenses) ||
        entry.licenses.length === 0 ||
        entry.licenses.length > MAX_ATOMS_PER_CHOICE
      ) {
        throw new Error('invalid choice');
      }
      totalText += entry.name.length + entry.version.length;
      if (totalText > MAX_TOTAL_TEXT) throw new Error('resource limit');

      const atoms: SpdxLicenseAtom[] = [];
      const selected = new Set<string>();
      for (let k = 0; k < entry.licenses.length; k++) {
        if (!Object.hasOwn(entry.licenses, k)) throw new Error('invalid license');
        const atom = entry.licenses[k];
        if (
          !atom ||
          typeof atom !== 'object' ||
          Array.isArray(atom) ||
          !validSpdxId(atom.license)
        ) {
          throw new Error('invalid license');
        }
        totalText += atom.license.length;
        if (atom.exception !== undefined) {
          if (!validSpdxId(atom.exception)) throw new Error('invalid exception');
          totalText += atom.exception.length;
          atoms.push({ license: atom.license, exception: atom.exception });
          selected.add(`${atom.license} WITH ${atom.exception}`);
        } else {
          atoms.push({ license: atom.license });
          selected.add(atom.license);
        }
        if (totalText > MAX_TOTAL_TEXT) throw new Error('resource limit');
      }

      choices.push({
        key: packageKey(entry.name, entry.version),
        name: entry.name,
        version: entry.version,
        atoms,
        selected,
      });
    }

    normalized.push({ id: candidate.id, choices });
  }

  normalized.sort((left, right) => compareCodeUnits(left.id, right.id));
  return normalized;
}

/**
 * Checks caller-supplied complete license choice assignments against normalized
 * SPDX expressions on both revisions and reports newly lost candidate IDs along
 * with the components responsible. Does not enumerate combinations or make legal
 * determinations.
 */
export function compareSpdxAlternativeBundleLoss(
  input: SpdxAlternativeBundleLossInput,
): SpdxAlternativeBundleLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }

  const candidates = validateCandidates(input.candidates);

  const missing: SpdxTopLevelDiagnostic[] = [];
  if (!input.before) missing.push({ code: 'missing-inventory', side: 'before' });
  if (!input.after) missing.push({ code: 'missing-inventory', side: 'after' });

  if (missing.length > 0) {
    return {
      validatorVersion: SPDX_ALTERNATIVE_BUNDLE_LOSS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      lostCandidates: [],
      inconclusiveCandidates: [],
      diagnostics: missing,
      summary: {
        candidateCount: candidates.length,
        evaluatedCount: 0,
        retainedCount: 0,
        lostCount: 0,
        unaffectedCount: 0,
        inconclusiveCount: 0,
      },
    };
  }

  const beforeSide = indexSide(input.before!);
  const afterSide = indexSide(input.after!);

  const evidenceLevel: 'static_tool' | 'model_inferred' =
    beforeSide.evidenceLevel === 'model_inferred' || afterSide.evidenceLevel === 'model_inferred'
      ? 'model_inferred'
      : 'static_tool';

  const lostCandidates: SpdxLostCandidate[] = [];
  const inconclusiveCandidates: SpdxInconclusiveCandidate[] = [];
  let retainedCount = 0;
  let unaffectedCount = 0;

  for (const candidate of candidates) {
    const diagnostics: SpdxCandidateDiagnostic[] = [];
    const seenKeys = new Set<string>();
    const duplicateKeys = new Set<string>();

    for (const choice of candidate.choices) {
      if (seenKeys.has(choice.key)) {
        if (!duplicateKeys.has(choice.key)) {
          duplicateKeys.add(choice.key);
          diagnostics.push({
            code: 'duplicate-choice',
            name: choice.name,
            version: choice.version,
          });
        }
        continue;
      }
      seenKeys.add(choice.key);

      for (const [sideName, side] of [
        ['before', beforeSide],
        ['after', afterSide],
      ] as const) {
        const component = side.components.get(choice.key);
        if (!component) {
          diagnostics.push({
            code: 'missing-component',
            side: sideName,
            name: choice.name,
            version: choice.version,
          });
        } else if (component.kind === 'inconclusive') {
          diagnostics.push({
            code: 'component-inconclusive',
            side: sideName,
            name: component.name,
            version: component.version,
            reason: component.reason,
          });
        }

        for (const atom of choice.atoms) {
          if (!side.knownLicenses.has(atom.license)) {
            diagnostics.push({
              code: 'unknown-identifier',
              side: sideName,
              name: choice.name,
              version: choice.version,
              kind: 'unknown-license',
              identifier: atom.license,
            });
          }
          if (atom.exception !== undefined && !side.knownExceptions.has(atom.exception)) {
            diagnostics.push({
              code: 'unknown-identifier',
              side: sideName,
              name: choice.name,
              version: choice.version,
              kind: 'unknown-exception',
              identifier: atom.exception,
            });
          }
        }
      }
    }

    for (const [sideName, side] of [
      ['before', beforeSide],
      ['after', afterSide],
    ] as const) {
      for (const [key, component] of side.components) {
        if (!seenKeys.has(key)) {
          diagnostics.push({
            code: 'incomplete-assignment',
            side: sideName,
            name: component.name,
            version: component.version,
          });
        }
      }
    }

    if (diagnostics.length > 0) {
      diagnostics.sort(diagnosticOrder);
      inconclusiveCandidates.push({ id: candidate.id, diagnostics });
      continue;
    }

    let validBefore = true;
    const failingComponents: SpdxComponentIdentity[] = [];

    for (const choice of candidate.choices) {
      const beforeComp = beforeSide.components.get(choice.key)!;
      const afterComp = afterSide.components.get(choice.key)!;
      if (beforeComp.kind !== 'normalized' || afterComp.kind !== 'normalized') {
        validBefore = false;
        break;
      }
      if (!satisfiesTree(beforeComp.tree, choice.selected)) {
        validBefore = false;
      }
      if (!satisfiesTree(afterComp.tree, choice.selected)) {
        failingComponents.push({ name: choice.name, version: choice.version });
      }
    }

    if (!validBefore) {
      unaffectedCount++;
      continue;
    }

    if (failingComponents.length > 0) {
      failingComponents.sort(identityOrder);
      lostCandidates.push({ id: candidate.id, failingComponents });
    } else {
      retainedCount++;
    }
  }

  return {
    validatorVersion: SPDX_ALTERNATIVE_BUNDLE_LOSS_VERSION,
    status: inconclusiveCandidates.length > 0 ? 'inconclusive' : 'compared',
    evidenceLevel,
    lostCandidates,
    inconclusiveCandidates,
    diagnostics: [],
    summary: {
      candidateCount: candidates.length,
      evaluatedCount: retainedCount + lostCandidates.length + unaffectedCount,
      retainedCount,
      lostCount: lostCandidates.length,
      unaffectedCount,
      inconclusiveCount: inconclusiveCandidates.length,
    },
  };
}
