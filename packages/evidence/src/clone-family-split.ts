import { repositoryRelativePath } from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const CLONE_FAMILY_MAX_FILES = 5000;
export const CLONE_FAMILY_MAX_OBSERVED_BLOCKS = 4000;
export const CLONE_FAMILY_MAX_CORRESPONDENCES = 4000;

export interface CloneFileInventory {
  readonly complete: boolean;
  readonly files: readonly string[];
}

export interface CloneFamilySnapshot {
  readonly complete: boolean;
  readonly pairs: readonly ClonePair[];
  readonly files: CloneFileInventory;
  readonly observedBlocks?: readonly CloneBlock[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
}

export interface CloneBlockCorrespondence {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface CloneFamilyMember {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface CloneFamilySplitDiagnostic {
  readonly code: 'clone-family-split';
  readonly baseMemberCount: number;
  readonly survivingMemberCount: number;
  readonly deletedMemberCount: number;
  readonly survivingGroups: readonly (readonly CloneFamilyMember[])[];
}

export interface CloneFamilySplitResult {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly CloneFamilySplitDiagnostic[];
}

interface CanonicalPair {
  readonly first: CloneBlock;
  readonly second: CloneBlock;
  readonly firstKey: string;
  readonly secondKey: string;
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
  return `${firstKey}\0${secondKey}`;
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

function copyBlock(block: CloneBlock): CloneBlock {
  return { path: block.path, start: block.start, end: block.end };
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
  return nodes;
}

function buildGraph(
  nodes: ReadonlyMap<string, CloneBlock>,
  pairs: readonly CanonicalPair[],
): UnionFind {
  const uf = new UnionFind();
  for (const key of nodes.keys()) uf.add(key);
  for (const pair of pairs) uf.union(pair.firstKey, pair.secondKey);
  return uf;
}

/**
 * Compares complete, trusted jscpd clone snapshots to identify formerly connected
 * clone families whose surviving stable members split into separate connected groups
 * on head. Does not assign severity or infer maintenance cost.
 */
export function detectCloneFamilySplits(
  base: CloneFamilySnapshot,
  head: CloneFamilySnapshot,
  correspondences: readonly CloneBlockCorrespondence[] = [],
): CloneFamilySplitResult {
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

  const families = new Map<string, string[]>();
  for (const key of baseNodes.keys()) {
    const root = baseGraph.find(key);
    let members = families.get(root);
    if (!members) {
      members = [];
      families.set(root, members);
    }
    members.push(key);
  }

  const diagnostics: CloneFamilySplitDiagnostic[] = [];
  for (const memberKeys of families.values()) {
    if (memberKeys.length < 2) continue;
    const survivingByHeadGroup = new Map<string, CloneFamilyMember[]>();
    let survivingMemberCount = 0;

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
      if (hKey === undefined || headBlock === undefined) continue;
      survivingMemberCount++;
      const groupRoot = headGraph.find(hKey);
      let group = survivingByHeadGroup.get(groupRoot);
      if (!group) {
        group = [];
        survivingByHeadGroup.set(groupRoot, group);
      }
      group.push({ base: copyBlock(baseBlock), head: copyBlock(headBlock) });
    }

    if (survivingMemberCount < 2 || survivingByHeadGroup.size < 2) continue;

    const survivingGroups = [...survivingByHeadGroup.values()]
      .map((group) => group.sort(compareMember))
      .sort((a, b) => compareMember(a[0]!, b[0]!));

    diagnostics.push({
      code: 'clone-family-split',
      baseMemberCount: memberKeys.length,
      survivingMemberCount,
      deletedMemberCount: memberKeys.length - survivingMemberCount,
      survivingGroups,
    });
  }

  diagnostics.sort((a, b) => compareMember(a.survivingGroups[0]![0]!, b.survivingGroups[0]![0]!));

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
