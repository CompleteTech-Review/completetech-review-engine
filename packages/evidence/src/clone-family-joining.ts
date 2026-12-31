import { repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import {
  compareCloneBlockRegressions,
  type CloneBlockIdentity,
  type CloneBlockIdentityPair,
  type CloneBlockSnapshot,
} from './clone-block-regressions.js';
import { NormalizationError } from './sarif.js';

const MAX_BASE_PAIRS = 2000;
const MAX_BASE_BLOCKS = MAX_BASE_PAIRS * 2;

export interface CloneFamilyWitness {
  readonly rootId: string;
  readonly blockCount: number;
  readonly pairCount: number;
  readonly representative: CloneBlockIdentity;
  readonly witnessPair: CloneBlockIdentityPair;
}

export interface CloneFamilyJoin {
  readonly first: CloneBlockIdentity & { readonly overlapsChangedLines: boolean };
  readonly second: CloneBlockIdentity & { readonly overlapsChangedLines: boolean };
  readonly firstFamily: CloneFamilyWitness;
  readonly secondFamily: CloneFamilyWitness;
}

export type CloneFamilyJoinResult =
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly joins: readonly CloneFamilyJoin[];
    }
  | {
      readonly complete: false;
      readonly reason: 'incomplete_snapshot' | 'ambiguous_block_identity';
      readonly evidenceCeiling: 'static_tool';
      readonly joins: readonly [];
    };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePair(a: CloneBlockIdentityPair, b: CloneBlockIdentityPair): number {
  return compareText(a.first.id, b.first.id) || compareText(a.second.id, b.second.id);
}

function normalizeBaseBlock(block: CloneBlockIdentity): CloneBlockIdentity {
  return {
    id: block.id,
    path: repositoryRelativePath(block.path, 'invalid_input'),
    start: block.start,
    end: block.end,
  };
}

function findRoot(parent: Map<string, string>, id: string): string {
  let root = id;
  while (parent.get(root) !== root) {
    root = parent.get(root)!;
  }
  let current = id;
  while (parent.get(current) !== root) {
    const next = parent.get(current)!;
    parent.set(current, root);
    current = next;
  }
  return root;
}

function unionRoots(parent: Map<string, string>, a: string, b: string): void {
  const rootA = findRoot(parent, a);
  const rootB = findRoot(parent, b);
  if (rootA === rootB) return;
  if (compareText(rootA, rootB) < 0) parent.set(rootB, rootA);
  else parent.set(rootA, rootB);
}

function indexBaseFamilies(
  pairs: readonly CloneBlockIdentityPair[],
): Map<string, CloneFamilyWitness> {
  if (pairs.length > MAX_BASE_PAIRS) throw new NormalizationError('size_limit');

  const blocks = new Map<string, CloneBlockIdentity>();
  const canonicalPairs = new Map<string, CloneBlockIdentityPair>();
  const parent = new Map<string, string>();

  for (let i = 0; i < pairs.length; i++) {
    const entry = pairs[i]!;
    const first = normalizeBaseBlock(entry.first);
    const second = normalizeBaseBlock(entry.second);
    const [left, right] = compareText(first.id, second.id) < 0 ? [first, second] : [second, first];

    for (const block of [left, right]) {
      if (!blocks.has(block.id)) {
        if (blocks.size >= MAX_BASE_BLOCKS) throw new NormalizationError('size_limit');
        blocks.set(block.id, block);
        parent.set(block.id, block.id);
      }
    }

    const key = JSON.stringify([left.id, right.id]);
    if (!canonicalPairs.has(key)) {
      canonicalPairs.set(key, { first: left, second: right });
      unionRoots(parent, left.id, right.id);
    }
  }

  const blockCounts = new Map<string, number>();
  for (const id of blocks.keys()) {
    const root = findRoot(parent, id);
    blockCounts.set(root, (blockCounts.get(root) ?? 0) + 1);
  }

  const pairCounts = new Map<string, number>();
  const witnessPairs = new Map<string, CloneBlockIdentityPair>();
  for (const pair of canonicalPairs.values()) {
    const root = findRoot(parent, pair.first.id);
    pairCounts.set(root, (pairCounts.get(root) ?? 0) + 1);
    const previous = witnessPairs.get(root);
    if (!previous || comparePair(pair, previous) < 0) witnessPairs.set(root, pair);
  }

  const witnesses = new Map<string, CloneFamilyWitness>();
  for (const [rootId, blockCount] of blockCounts) {
    if (blockCount < 2) continue;
    const representative = blocks.get(rootId)!;
    const witnessPair = witnessPairs.get(rootId);
    const pairCount = pairCounts.get(rootId) ?? 0;
    if (!witnessPair || pairCount < 1) continue;
    witnesses.set(rootId, {
      rootId,
      blockCount,
      pairCount,
      representative,
      witnessPair,
    });
  }

  const byBlockId = new Map<string, CloneFamilyWitness>();
  for (const id of blocks.keys()) {
    const root = findRoot(parent, id);
    const witness = witnesses.get(root);
    if (witness) byBlockId.set(id, witness);
  }
  return byBlockId;
}

/**
 * Detects newly introduced head clone pairs with changed-line overlap that connect
 * two previously separate nontrivial base clone components.
 *
 * Reuses `compareCloneBlockRegressions` for identity validation, snapshot
 * completeness, ambiguity detection, unordered pair canonicalization, and
 * changed-line semantics. Reports static observations only.
 */
export function detectCloneFamilyJoins(input: {
  readonly base: CloneBlockSnapshot;
  readonly head: CloneBlockSnapshot;
  readonly changedFiles: readonly ChangedFile[];
}): CloneFamilyJoinResult {
  const comparison = compareCloneBlockRegressions(input);
  if (!comparison.complete) {
    return {
      complete: false,
      reason: comparison.reason,
      evidenceCeiling: 'static_tool',
      joins: [],
    };
  }

  const baseFamilies = indexBaseFamilies(input.base.pairs);
  const joins: CloneFamilyJoin[] = [];
  for (const regression of comparison.regressions) {
    const firstFamily = baseFamilies.get(regression.first.id);
    const secondFamily = baseFamilies.get(regression.second.id);
    if (!firstFamily || !secondFamily) continue;
    if (firstFamily.rootId === secondFamily.rootId) continue;
    joins.push({
      first: regression.first,
      second: regression.second,
      firstFamily,
      secondFamily,
    });
  }

  return {
    complete: true,
    evidenceCeiling: 'static_tool',
    joins,
  };
}
