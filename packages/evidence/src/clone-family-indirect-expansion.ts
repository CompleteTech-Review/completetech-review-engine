import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
} from './changed-lines.js';
import type { CloneBlockIdentity, CloneBlockSnapshot } from './clone-block-regressions.js';
import { NormalizationError } from './sarif.js';

const MAX_PAIRS = 2000;
const MAX_BLOCKS = MAX_PAIRS * 2;
const MAX_ID_LENGTH = 256;

export interface CloneFamilyIndirectPeer {
  readonly peer: CloneBlockIdentity;
  readonly witnessPath: readonly CloneBlockIdentity[];
}

export interface CloneFamilyIndirectExpansionDiagnostic {
  readonly code: 'clone-family-indirect-expansion';
  readonly block: CloneBlockIdentity;
  readonly indirectPeerCount: number;
  readonly peers: readonly CloneFamilyIndirectPeer[];
}

export type CloneFamilyIndirectExpansionResult =
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly source: 'static_tool';
      readonly expansions: readonly CloneFamilyIndirectExpansionDiagnostic[];
    }
  | {
      readonly complete: false;
      readonly reason: 'incomplete_snapshot' | 'ambiguous_block_identity';
      readonly evidenceCeiling: 'static_tool';
      readonly source: 'static_tool';
      readonly expansions: readonly [];
    };

interface NormalizedSnapshot {
  readonly blocks: Map<string, CloneBlockIdentity>;
  readonly pairs: Map<string, readonly [CloneBlockIdentity, CloneBlockIdentity]>;
  readonly ambiguous: boolean;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(): never {
  throw new NormalizationError('invalid_input');
}

function normalizeBlock(value: CloneBlockIdentity): CloneBlockIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { id, path, start, end } = value;
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > MAX_ID_LENGTH ||
    id.trim() !== id ||
    [...id].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    return invalid();
  return { id, path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

function normalizeSnapshot(snapshot: CloneBlockSnapshot): NormalizedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.pairs)
  )
    return invalid();
  if (snapshot.pairs.length > MAX_PAIRS) throw new NormalizationError('size_limit');

  const blocks = new Map<string, CloneBlockIdentity>();
  const ambiguous = new Set<string>();
  const pairs = new Map<string, readonly [CloneBlockIdentity, CloneBlockIdentity]>();

  for (let index = 0; index < snapshot.pairs.length; index++) {
    if (!Object.hasOwn(snapshot.pairs, index)) return invalid();
    const entry = snapshot.pairs[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid();
    const first = normalizeBlock(entry.first);
    const second = normalizeBlock(entry.second);
    if (first.id === second.id) return invalid();
    for (const current of [first, second]) {
      const previous = blocks.get(current.id);
      if (
        previous &&
        (previous.path !== current.path ||
          previous.start !== current.start ||
          previous.end !== current.end)
      ) {
        ambiguous.add(current.id);
      } else if (!previous) {
        if (blocks.size >= MAX_BLOCKS) throw new NormalizationError('size_limit');
        blocks.set(current.id, current);
      }
    }
    const [left, right] = compareText(first.id, second.id) < 0 ? [first, second] : [second, first];
    const key = JSON.stringify([left.id, right.id]);
    if (!pairs.has(key)) pairs.set(key, [left, right]);
  }

  return { blocks, pairs, ambiguous: ambiguous.size > 0 };
}

function overlapsChangedLines(index: ChangedLineIndex, block: CloneBlockIdentity): boolean {
  const ranges = index.get(block.path) ?? [];
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle]!.end < block.start) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length && ranges[low]!.start <= block.end;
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

function buildBaseRoots(base: NormalizedSnapshot): Map<string, string> {
  const parent = new Map<string, string>();
  for (const id of base.blocks.keys()) parent.set(id, id);
  for (const [left, right] of base.pairs.values()) {
    unionRoots(parent, left.id, right.id);
  }
  const roots = new Map<string, string>();
  for (const id of base.blocks.keys()) roots.set(id, findRoot(parent, id));
  return roots;
}

function buildSortedAdjacency(snapshot: NormalizedSnapshot): Map<string, readonly string[]> {
  const adjacency = new Map<string, string[]>();
  for (const id of snapshot.blocks.keys()) adjacency.set(id, []);
  for (const [left, right] of snapshot.pairs.values()) {
    adjacency.get(left.id)!.push(right.id);
    adjacency.get(right.id)!.push(left.id);
  }
  for (const neighbors of adjacency.values()) {
    neighbors.sort(compareText);
  }
  return adjacency;
}

function reconstructWitnessPath(
  prev: ReadonlyMap<string, string>,
  headBlocks: ReadonlyMap<string, CloneBlockIdentity>,
  startId: string,
  targetId: string,
): CloneBlockIdentity[] {
  const ids: string[] = [];
  let current: string | undefined = targetId;
  while (current !== undefined) {
    ids.push(current);
    if (current === startId) break;
    current = prev.get(current);
  }
  ids.reverse();
  return ids.map((id) => ({ ...headBlocks.get(id)! }));
}

/**
 * Measures the indirect connectivity expansion caused by new head bridges between
 * previously separate clone families.
 *
 * Reuses the normalized snapshot schema and stable block identities from
 * `clone-block-regressions` / `clone-family-joining`. For each changed surviving
 * block, identifies previously separate surviving blocks reachable on `head`
 * through two or more pairs (excluding direct neighbors) and emits a single
 * deterministic shortest witness path per peer using lexicographical tie-breaking.
 * Reports static observations only.
 */
export function detectCloneFamilyIndirectExpansion(input: {
  readonly base: CloneBlockSnapshot;
  readonly head: CloneBlockSnapshot;
  readonly changedFiles: readonly ChangedFile[];
}): CloneFamilyIndirectExpansionResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const changedIndex = indexChangedLines(input.changedFiles);
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);

  if (!input.base.complete || !input.head.complete) {
    return {
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    };
  }
  if (base.ambiguous || head.ambiguous) {
    return {
      complete: false,
      reason: 'ambiguous_block_identity',
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      expansions: [],
    };
  }

  const baseRoots = buildBaseRoots(base);
  const headAdjacency = buildSortedAdjacency(head);

  const survivingIds = [...head.blocks.keys()]
    .filter((id) => base.blocks.has(id))
    .sort(compareText);
  const expansions: CloneFamilyIndirectExpansionDiagnostic[] = [];

  for (const startId of survivingIds) {
    const startBlock = head.blocks.get(startId)!;
    if (!overlapsChangedLines(changedIndex, startBlock)) continue;
    const startBaseRoot = baseRoots.get(startId)!;

    const distance = new Map<string, number>([[startId, 0]]);
    const prev = new Map<string, string>();
    const queue: string[] = [startId];
    let headIndex = 0;

    while (headIndex < queue.length) {
      const current = queue[headIndex++]!;
      const nextDistance = distance.get(current)! + 1;
      for (const neighbor of headAdjacency.get(current)!) {
        if (distance.has(neighbor)) continue;
        distance.set(neighbor, nextDistance);
        prev.set(neighbor, current);
        queue.push(neighbor);
      }
    }

    const peers: CloneFamilyIndirectPeer[] = [];
    for (const [candidateId, dist] of distance) {
      if (candidateId === startId || dist < 2) continue;
      const candidateBaseRoot = baseRoots.get(candidateId);
      if (candidateBaseRoot === undefined || candidateBaseRoot === startBaseRoot) continue;
      peers.push({
        peer: { ...head.blocks.get(candidateId)! },
        witnessPath: reconstructWitnessPath(prev, head.blocks, startId, candidateId),
      });
    }

    if (peers.length === 0) continue;
    peers.sort((a, b) => compareText(a.peer.id, b.peer.id));
    expansions.push({
      code: 'clone-family-indirect-expansion',
      block: { ...startBlock },
      indirectPeerCount: peers.length,
      peers,
    });
  }

  return {
    complete: true,
    evidenceCeiling: 'static_tool',
    source: 'static_tool',
    expansions,
  };
}
