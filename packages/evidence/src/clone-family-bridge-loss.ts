import { repositoryRelativePath } from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import {
  CLONE_FAMILY_MAX_CORRESPONDENCES,
  CLONE_FAMILY_MAX_FILES,
  CLONE_FAMILY_MAX_OBSERVED_BLOCKS,
  type CloneBlockCorrespondence,
  type CloneFamilyMember,
  type CloneFamilySnapshot,
  type CloneFileInventory,
} from './clone-family-split.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const CLONE_FAMILY_BRIDGE_MAX_NODES = 4000;

export interface CloneFamilyBridgeLossDiagnostic {
  readonly code: 'clone-family-bridge-loss';
  readonly memberCount: number;
  readonly basePairCount: number;
  readonly headPairCount: number;
  readonly removedPairCount: number;
  readonly first: CloneFamilyMember;
  readonly second: CloneFamilyMember;
  readonly sideSizes: readonly [number, number];
}

export interface CloneFamilyBridgeLossResult {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly CloneFamilyBridgeLossDiagnostic[];
}

interface CanonicalPair {
  readonly first: CloneBlock;
  readonly second: CloneBlock;
  readonly firstKey: string;
  readonly secondKey: string;
}

interface BridgeInfo {
  readonly firstKey: string;
  readonly secondKey: string;
  readonly sideSizes: readonly [number, number];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function compareMember(a: CloneFamilyMember, b: CloneFamilyMember): number {
  return compareBlock(a.head, b.head) || compareBlock(a.base, b.base);
}

function blockKey(block: CloneBlock): string {
  return JSON.stringify([block.path, block.start, block.end]);
}

function pairKey(firstKey: string, secondKey: string): string {
  return compareText(firstKey, secondKey) <= 0
    ? `${firstKey}\0${secondKey}`
    : `${secondKey}\0${firstKey}`;
}

function copyBlock(block: CloneBlock): CloneBlock {
  return { path: block.path, start: block.start, end: block.end };
}

function assertRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function validateBlock(value: unknown): CloneBlock {
  const row = assertRecord(value);
  const { path, start, end } = row;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    (start as number) < 1 ||
    (end as number) < (start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    path: repositoryRelativePath(path, 'invalid_input'),
    start: start as number,
    end: end as number,
  };
}

function assertSnapshotHeader(snapshot: CloneFamilySnapshot): {
  readonly provenance: TrustedToolProvenance;
} {
  const row = assertRecord(snapshot);
  if (row.complete !== true) throw new NormalizationError('invalid_input');
  const origin = row.origin;
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin as string))
    throw new NormalizationError('invalid_input');
  if (origin !== 'executed') throw new NormalizationError('invalid_provenance');
  const provenance = row.provenance as TrustedToolProvenance;
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  return { provenance };
}

function indexFiles(inventory: CloneFileInventory): Set<string> {
  const row = assertRecord(inventory);
  if (row.complete !== true || !Array.isArray(row.files))
    throw new NormalizationError('invalid_input');
  const count = row.files.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_MAX_FILES) throw new NormalizationError('size_limit');
  const files = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(row.files, i)) throw new NormalizationError('invalid_input');
    const raw = row.files[i];
    if (typeof raw !== 'string') throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(raw, 'invalid_input');
    if (files.has(path)) throw new NormalizationError('invalid_input');
    files.add(path);
  }
  return files;
}

function assertFileCovered(files: ReadonlySet<string>, path: string): void {
  if (!files.has(path)) throw new NormalizationError('invalid_input');
}

function canonicalizePairs(
  pairs: readonly ClonePair[],
  files: ReadonlySet<string>,
): CanonicalPair[] {
  if (!Array.isArray(pairs)) throw new NormalizationError('invalid_input');
  const count = pairs.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  const unique = new Map<string, CanonicalPair>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(pairs, i)) throw new NormalizationError('invalid_input');
    const pair = assertRecord(pairs[i]);
    let first = validateBlock(pair.first);
    let second = validateBlock(pair.second);
    assertFileCovered(files, first.path);
    assertFileCovered(files, second.path);
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    const firstKey = blockKey(first);
    const secondKey = blockKey(second);
    const key = pairKey(firstKey, secondKey);
    if (!unique.has(key)) unique.set(key, { first, second, firstKey, secondKey });
  }
  return [...unique.values()].sort(
    (a, b) => compareBlock(a.first, b.first) || compareBlock(a.second, b.second),
  );
}

function indexObservedBlocks(
  observed: readonly CloneBlock[] | undefined,
  files: ReadonlySet<string>,
): Map<string, CloneBlock> {
  const blocks = new Map<string, CloneBlock>();
  if (observed === undefined) return blocks;
  if (!Array.isArray(observed)) throw new NormalizationError('invalid_input');
  const count = observed.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_MAX_OBSERVED_BLOCKS) throw new NormalizationError('size_limit');
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(observed, i)) throw new NormalizationError('invalid_input');
    const block = validateBlock(observed[i]);
    assertFileCovered(files, block.path);
    const key = blockKey(block);
    if (!blocks.has(key)) blocks.set(key, block);
  }
  return blocks;
}

function indexCorrespondences(
  correspondences: readonly CloneBlockCorrespondence[],
  baseFiles: ReadonlySet<string>,
  headFiles: ReadonlySet<string>,
): {
  readonly baseToHead: Map<string, CloneBlock>;
  readonly headMapped: Set<string>;
} {
  if (!Array.isArray(correspondences)) throw new NormalizationError('invalid_input');
  const count = correspondences.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_MAX_CORRESPONDENCES) throw new NormalizationError('size_limit');
  const baseToHead = new Map<string, CloneBlock>();
  const headMapped = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(correspondences, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(correspondences[i]);
    const base = validateBlock(entry.base);
    const head = validateBlock(entry.head);
    assertFileCovered(baseFiles, base.path);
    assertFileCovered(headFiles, head.path);
    const bKey = blockKey(base);
    const hKey = blockKey(head);
    if (baseToHead.has(bKey) || headMapped.has(hKey)) throw new NormalizationError('invalid_input');
    baseToHead.set(bKey, head);
    headMapped.add(hKey);
  }
  return { baseToHead, headMapped };
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  private readonly rank = new Map<string, number>();

  add(key: string): void {
    if (!this.parent.has(key)) {
      this.parent.set(key, key);
      this.rank.set(key, 0);
    }
  }

  find(key: string): string {
    let root = key;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    let current = key;
    while (current !== root) {
      const next = this.parent.get(current)!;
      this.parent.set(current, root);
      current = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    this.add(a);
    this.add(b);
    let rootA = this.find(a);
    let rootB = this.find(b);
    if (rootA === rootB) return;
    const rankA = this.rank.get(rootA)!;
    const rankB = this.rank.get(rootB)!;
    if (rankA < rankB) [rootA, rootB] = [rootB, rootA];
    this.parent.set(rootB, rootA);
    if (rankA === rankB) this.rank.set(rootA, rankA + 1);
  }
}

function collectNodes(
  pairs: readonly CanonicalPair[],
  observed: ReadonlyMap<string, CloneBlock>,
): Map<string, CloneBlock> {
  const nodes = new Map<string, CloneBlock>();
  for (const pair of pairs) {
    if (!nodes.has(pair.firstKey)) nodes.set(pair.firstKey, pair.first);
    if (!nodes.has(pair.secondKey)) nodes.set(pair.secondKey, pair.second);
  }
  for (const [key, block] of observed.entries()) {
    if (!nodes.has(key)) nodes.set(key, block);
  }
  if (nodes.size > CLONE_FAMILY_BRIDGE_MAX_NODES) throw new NormalizationError('size_limit');
  return nodes;
}

function buildGraph(
  nodes: ReadonlyMap<string, CloneBlock>,
  pairs: readonly CanonicalPair[],
): {
  readonly uf: UnionFind;
  readonly adjacency: Map<string, string[]>;
} {
  const uf = new UnionFind();
  const adjacency = new Map<string, string[]>();
  for (const key of nodes.keys()) {
    uf.add(key);
    adjacency.set(key, []);
  }
  for (const pair of pairs) {
    if (pair.firstKey === pair.secondKey) continue;
    uf.union(pair.firstKey, pair.secondKey);
    adjacency.get(pair.firstKey)!.push(pair.secondKey);
    adjacency.get(pair.secondKey)!.push(pair.firstKey);
  }
  return { uf, adjacency };
}

/**
 * Iterative Tarjan bridge-finding on a single connected simple undirected component.
 * Returns bridge edges with sorted vertex counts for the two resulting sides.
 */
function findBridges(
  componentKeys: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): Map<string, BridgeInfo> {
  const bridges = new Map<string, BridgeInfo>();
  const total = componentKeys.length;
  if (total < 2) return bridges;

  const disc = new Map<string, number>();
  const low = new Map<string, number>();
  const subtreeSize = new Map<string, number>();
  const parent = new Map<string, string | null>();
  const nextIndex = new Map<string, number>();

  const root = componentKeys[0]!;
  let timer = 0;

  disc.set(root, timer);
  low.set(root, timer);
  timer++;
  subtreeSize.set(root, 1);
  parent.set(root, null);
  nextIndex.set(root, 0);

  const stack: string[] = [root];

  while (stack.length > 0) {
    const u = stack[stack.length - 1]!;
    const neighbors = adjacency.get(u) ?? [];
    const idx = nextIndex.get(u)!;

    if (idx < neighbors.length) {
      nextIndex.set(u, idx + 1);
      const v = neighbors[idx]!;
      if (!disc.has(v)) {
        parent.set(v, u);
        disc.set(v, timer);
        low.set(v, timer);
        timer++;
        subtreeSize.set(v, 1);
        nextIndex.set(v, 0);
        stack.push(v);
      } else if (v !== parent.get(u)) {
        const currentLow = low.get(u)!;
        const neighborDisc = disc.get(v)!;
        if (neighborDisc < currentLow) low.set(u, neighborDisc);
      }
    } else {
      stack.pop();
      const p = parent.get(u);
      if (p !== null && p !== undefined) {
        const sizeU = subtreeSize.get(u)!;
        subtreeSize.set(p, subtreeSize.get(p)! + sizeU);
        const lowU = low.get(u)!;
        const lowP = low.get(p)!;
        if (lowU < lowP) low.set(p, lowU);
        if (lowU > disc.get(p)!) {
          const otherSize = total - sizeU;
          const sideSizes: [number, number] =
            sizeU <= otherSize ? [sizeU, otherSize] : [otherSize, sizeU];
          const [firstKey, secondKey] = compareText(p, u) <= 0 ? [p, u] : [u, p];
          bridges.set(pairKey(firstKey, secondKey), { firstKey, secondKey, sideSizes });
        }
      }
    }
  }

  return bridges;
}

/**
 * Compares complete, trusted jscpd clone snapshots to identify surviving pairs
 * that become undirected bridges inside retained clone families with unchanged
 * membership. Does not assign severity, infer developer intent, or retain excerpts.
 */
export function detectCloneFamilyBridgeLoss(
  base: CloneFamilySnapshot,
  head: CloneFamilySnapshot,
  correspondences: readonly CloneBlockCorrespondence[] = [],
): CloneFamilyBridgeLossResult {
  const baseHeader = assertSnapshotHeader(base);
  const headHeader = assertSnapshotHeader(head);
  if (baseHeader.provenance.toolVersion !== headHeader.provenance.toolVersion)
    throw new NormalizationError('invalid_provenance');

  const baseFiles = indexFiles(base.files);
  const headFiles = indexFiles(head.files);
  const basePairs = canonicalizePairs(base.pairs, baseFiles);
  const headPairs = canonicalizePairs(head.pairs, headFiles);
  const baseObserved = indexObservedBlocks(base.observedBlocks, baseFiles);
  const headObserved = indexObservedBlocks(head.observedBlocks, headFiles);
  const { baseToHead, headMapped } = indexCorrespondences(correspondences, baseFiles, headFiles);

  const baseNodes = collectNodes(basePairs, baseObserved);
  const headNodes = collectNodes(headPairs, headObserved);
  const baseGraph = buildGraph(baseNodes, basePairs);
  const headGraph = buildGraph(headNodes, headPairs);

  const baseFamilies = new Map<string, string[]>();
  for (const key of baseNodes.keys()) {
    const root = baseGraph.uf.find(key);
    let members = baseFamilies.get(root);
    if (!members) {
      members = [];
      baseFamilies.set(root, members);
    }
    members.push(key);
  }

  const headComponentSizes = new Map<string, number>();
  for (const key of headNodes.keys()) {
    const root = headGraph.uf.find(key);
    headComponentSizes.set(root, (headComponentSizes.get(root) ?? 0) + 1);
  }

  const diagnostics: CloneFamilyBridgeLossDiagnostic[] = [];

  for (const memberKeys of baseFamilies.values()) {
    if (memberKeys.length < 2) continue;

    // Require a bijection between base family members and a single head component
    // of identical size (unchanged membership, still connected).
    const baseKeyToHeadKey = new Map<string, string>();
    const headKeyToMember = new Map<string, CloneFamilyMember>();
    let headRoot: string | undefined;
    let retainedUnchanged = true;

    for (const bKey of memberKeys) {
      const baseBlock = baseNodes.get(bKey)!;
      let hKey: string | undefined;
      let headBlock: CloneBlock | undefined;
      const mapped = baseToHead.get(bKey);
      if (mapped) {
        const candidateKey = blockKey(mapped);
        if (headNodes.has(candidateKey)) {
          hKey = candidateKey;
          headBlock = headNodes.get(candidateKey)!;
        }
      } else if (!headMapped.has(bKey) && headNodes.has(bKey)) {
        hKey = bKey;
        headBlock = headNodes.get(bKey)!;
      }

      if (hKey === undefined || headBlock === undefined || headKeyToMember.has(hKey)) {
        retainedUnchanged = false;
        break;
      }

      const currentRoot = headGraph.uf.find(hKey);
      if (headRoot === undefined) headRoot = currentRoot;
      else if (headRoot !== currentRoot) {
        retainedUnchanged = false;
        break;
      }

      baseKeyToHeadKey.set(bKey, hKey);
      headKeyToMember.set(hKey, { base: copyBlock(baseBlock), head: copyBlock(headBlock) });
    }

    if (!retainedUnchanged || headRoot === undefined) continue;
    if (headComponentSizes.get(headRoot) !== memberKeys.length) continue;

    // Compare undirected edges in canonical head-key space.
    const baseEdgeKeys = new Set<string>();
    const baseMemberSet = new Set(memberKeys);
    for (const bKey of memberKeys) {
      const hU = baseKeyToHeadKey.get(bKey)!;
      for (const bNeighbor of baseGraph.adjacency.get(bKey) ?? []) {
        if (!baseMemberSet.has(bNeighbor) || compareText(bKey, bNeighbor) >= 0) continue;
        const hV = baseKeyToHeadKey.get(bNeighbor)!;
        baseEdgeKeys.add(pairKey(hU, hV));
      }
    }

    const headKeys = [...headKeyToMember.keys()];
    const headEdgeKeys = new Set<string>();
    for (const hKey of headKeys) {
      for (const hNeighbor of headGraph.adjacency.get(hKey) ?? []) {
        if (!headKeyToMember.has(hNeighbor) || compareText(hKey, hNeighbor) >= 0) continue;
        headEdgeKeys.add(pairKey(hKey, hNeighbor));
      }
    }

    let removedPairCount = 0;
    for (const key of baseEdgeKeys) {
      if (!headEdgeKeys.has(key)) removedPairCount++;
    }
    if (removedPairCount === 0) continue;

    // Map base bridges into canonical head-key space so we can compare directly.
    const rawBaseBridges = findBridges(memberKeys, baseGraph.adjacency);
    const baseBridgesInHeadKeys = new Set<string>();
    for (const bridge of rawBaseBridges.values()) {
      const hU = baseKeyToHeadKey.get(bridge.firstKey)!;
      const hV = baseKeyToHeadKey.get(bridge.secondKey)!;
      baseBridgesInHeadKeys.add(pairKey(hU, hV));
    }

    const headBridges = findBridges(headKeys, headGraph.adjacency);
    for (const [edgeKey, bridge] of headBridges.entries()) {
      if (!baseEdgeKeys.has(edgeKey)) continue;
      if (baseBridgesInHeadKeys.has(edgeKey)) continue;

      let first = headKeyToMember.get(bridge.firstKey)!;
      let second = headKeyToMember.get(bridge.secondKey)!;
      if (compareMember(first, second) > 0) [first, second] = [second, first];

      diagnostics.push({
        code: 'clone-family-bridge-loss',
        memberCount: memberKeys.length,
        basePairCount: baseEdgeKeys.size,
        headPairCount: headEdgeKeys.size,
        removedPairCount,
        first: { base: copyBlock(first.base), head: copyBlock(first.head) },
        second: { base: copyBlock(second.base), head: copyBlock(second.head) },
        sideSizes: bridge.sideSizes,
      });
    }
  }

  diagnostics.sort((a, b) => compareMember(a.first, b.first) || compareMember(a.second, b.second));

  return {
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tool: {
      name: headHeader.provenance.toolName,
      version: headHeader.provenance.toolVersion,
      tier: 0,
    },
    diagnostics,
  };
}
