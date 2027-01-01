import {
  compareSpdxExpressionGroupings,
  type CanonicalSpdxNode,
  type SpdxExpressionGroupingInput,
} from './spdx-expression-grouping.js';

export const SPDX_LICENSE_PAIR_OBLIGATIONS_VERSION = '1.0.0';

const MAX_PAIRS = 256;
const MAX_IDENTIFIER_LENGTH = 128;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const RESERVED_TOKENS = new Set(['AND', 'OR', 'WITH', 'NONE', 'NOASSERTION']);

// 4-bit presence mask over the four (hasFirst, hasSecond) combinations of an alternative.
const PRESENCE_NONE = 1 << 0; // 00: neither atom selected
const PRESENCE_FIRST = 1 << 1; // 10: first selected without second
const PRESENCE_SECOND = 1 << 2; // 01: second selected without first
const PRESENCE_BOTH = 1 << 3; // 11: both atoms selected

// Precomputed table mapping two 4-bit presence masks through AND (set union of selected atoms).
const AND_MASK_TABLE = buildAndMaskTable();

function buildAndMaskTable(): Uint16Array {
  const table = new Uint16Array(16 * 16);
  for (let left = 0; left < 16; left++) {
    for (let right = 0; right < 16; right++) {
      let combined = 0;
      for (let l = 0; l < 4; l++) {
        if ((left & (1 << l)) === 0) continue;
        for (let r = 0; r < 4; r++) {
          if ((right & (1 << r)) === 0) continue;
          combined |= 1 << (l | r);
        }
      }
      table[left * 16 + right] = combined;
    }
  }
  return table;
}

export interface SpdxLicenseAtomPair {
  readonly first: string;
  readonly second: string;
}

export interface SpdxLicensePairObligationsInput extends SpdxExpressionGroupingInput {
  readonly pairs: readonly SpdxLicenseAtomPair[];
}

export interface SpdxLicensePairPresence {
  readonly firstPossible: boolean;
  readonly firstWithoutSecondPossible: boolean;
}

export interface SpdxLicensePairCouplingChange {
  readonly name: string;
  readonly version: string;
  readonly first: string;
  readonly second: string;
  readonly before: SpdxLicensePairPresence;
  readonly after: SpdxLicensePairPresence;
}

export interface SpdxLicensePairObligationsResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly changes: readonly SpdxLicensePairCouplingChange[];
  readonly unmatchedCount: number;
  readonly inconclusive: readonly {
    readonly name: string;
    readonly version: string;
    readonly diagnostics: readonly {
      readonly code: 'ambiguous-observation' | 'unsupported-expression' | 'unknown-identifier';
      readonly side: 'before' | 'after';
    }[];
  }[];
  readonly diagnostics: readonly {
    readonly code: 'missing-inventory';
    readonly side: 'before' | 'after';
  }[];
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function isValidIdentifier(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= MAX_IDENTIFIER_LENGTH &&
    IDENTIFIER_PATTERN.test(id) &&
    !RESERVED_TOKENS.has(id) &&
    !/^LicenseRef-/i.test(id) &&
    !/^DocumentRef-/i.test(id)
  );
}

function isValidAtom(atom: unknown): atom is string {
  if (typeof atom !== 'string' || atom.length === 0) return false;
  const parts = atom.split(' WITH ');
  if (parts.length === 1) return isValidIdentifier(parts[0]!);
  if (parts.length === 2) return isValidIdentifier(parts[0]!) && isValidIdentifier(parts[1]!);
  return false;
}

function validatePairs(pairs: readonly SpdxLicenseAtomPair[]): SpdxLicenseAtomPair[] {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAIRS) {
    throw new Error('invalid pairs');
  }
  const seen = new Set<string>();
  const validated: SpdxLicenseAtomPair[] = [];
  for (let i = 0; i < pairs.length; i++) {
    if (!Object.hasOwn(pairs, i)) throw new Error('invalid pairs');
    const entry = pairs[i];
    if (entry === null || typeof entry !== 'object') throw new Error('invalid pairs');
    const { first, second } = entry;
    if (!isValidAtom(first) || !isValidAtom(second) || first === second) {
      throw new Error('invalid pairs');
    }
    const key = `${first.length}:${first}${second}`;
    if (seen.has(key)) throw new Error('invalid pairs');
    seen.add(key);
    validated.push({ first, second });
  }
  validated.sort((left, right) => {
    const byFirst = compareCodeUnits(left.first, right.first);
    return byFirst !== 0 ? byFirst : compareCodeUnits(left.second, right.second);
  });
  return validated;
}

function atomSpelling(node: CanonicalSpdxNode): string | undefined {
  if (node.type === 'license') return node.id;
  if (node.type === 'with') return `${node.license} WITH ${node.exception}`;
  return undefined;
}

/**
 * Iteratively evaluates the 4-bit (first, second) presence mask for every
 * alternative of a canonical SPDX tree without expanding all alternatives.
 */
function evaluatePresenceMask(root: CanonicalSpdxNode, first: string, second: string): number {
  type Frame =
    | { readonly kind: 'enter'; readonly node: CanonicalSpdxNode }
    | { readonly kind: 'combine'; readonly type: 'and' | 'or'; readonly count: number };

  const frames: Frame[] = [{ kind: 'enter', node: root }];
  const masks: number[] = [];

  while (frames.length > 0) {
    const frame = frames.pop()!;
    if (frame.kind === 'enter') {
      const atom = atomSpelling(frame.node);
      if (atom !== undefined) {
        if (atom === first) masks.push(PRESENCE_FIRST);
        else if (atom === second) masks.push(PRESENCE_SECOND);
        else masks.push(PRESENCE_NONE);
        continue;
      }
      const { type, operands } = frame.node as Extract<CanonicalSpdxNode, { type: 'and' | 'or' }>;
      frames.push({ kind: 'combine', type, count: operands.length });
      for (let i = operands.length - 1; i >= 0; i--) {
        frames.push({ kind: 'enter', node: operands[i]! });
      }
      continue;
    }

    const start = masks.length - frame.count;
    let acc = masks[start]!;
    if (frame.type === 'or') {
      for (let i = start + 1; i < masks.length; i++) {
        acc |= masks[i]!;
      }
    } else {
      for (let i = start + 1; i < masks.length; i++) {
        acc = AND_MASK_TABLE[acc * 16 + masks[i]!]!;
      }
    }
    masks.length = start;
    masks.push(acc);
  }

  return masks[0] ?? PRESENCE_NONE;
}

function presenceFromMask(mask: number): SpdxLicensePairPresence {
  return {
    firstPossible: (mask & (PRESENCE_FIRST | PRESENCE_BOTH)) !== 0,
    firstWithoutSecondPossible: (mask & PRESENCE_FIRST) !== 0,
  };
}

/**
 * Detects structural SPDX expression changes that force `second` to be selected
 * whenever `first` is selected for an explicit ordered pair of atoms, even when
 * neither atom is globally mandatory. Makes no legal or policy conclusion.
 */
export function compareSpdxLicensePairObligations({
  before = null,
  after = null,
  pairs,
}: SpdxLicensePairObligationsInput): SpdxLicensePairObligationsResult {
  const validatedPairs = validatePairs(pairs);
  const grouped = compareSpdxExpressionGroupings({ before, after });
  const changes: SpdxLicensePairCouplingChange[] = [];

  // Equal canonical trees necessarily yield identical presence masks.
  for (const change of grouped.changes) {
    for (const pair of validatedPairs) {
      const beforePresence = presenceFromMask(
        evaluatePresenceMask(change.before.tree, pair.first, pair.second),
      );
      if (!beforePresence.firstWithoutSecondPossible) continue;

      const afterPresence = presenceFromMask(
        evaluatePresenceMask(change.after.tree, pair.first, pair.second),
      );
      if (!afterPresence.firstPossible || afterPresence.firstWithoutSecondPossible) continue;

      changes.push({
        name: change.name,
        version: change.version,
        first: pair.first,
        second: pair.second,
        before: beforePresence,
        after: afterPresence,
      });
    }
  }

  return {
    validatorVersion: SPDX_LICENSE_PAIR_OBLIGATIONS_VERSION,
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
