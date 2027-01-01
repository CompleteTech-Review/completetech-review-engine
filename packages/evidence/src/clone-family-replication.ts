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

export const CLONE_FAMILY_REPLICATION_MAX_FILES = CLONE_FAMILY_MAX_FILES;
export const CLONE_FAMILY_REPLICATION_MAX_OBSERVED_BLOCKS = CLONE_FAMILY_MAX_OBSERVED_BLOCKS;
export const CLONE_FAMILY_REPLICATION_MAX_CORRESPONDENCES = CLONE_FAMILY_MAX_CORRESPONDENCES;
export const CLONE_FAMILY_REPLICATION_MAX_FILE_CORRESPONDENCES = CLONE_FAMILY_MAX_FILES;

export interface CloneFileCorrespondence {
  readonly base: string;
  readonly head: string;
}

export interface CloneFamilyReplicationInput {
  readonly base: CloneFamilySnapshot;
  readonly head: CloneFamilySnapshot;
  readonly blockCorrespondences?: readonly CloneBlockCorrespondence[];
  readonly fileCorrespondences?: readonly CloneFileCorrespondence[];
}

export interface CloneFamilyExpansion {
  readonly code: 'clone-family-replication';
  readonly baseFileCount: number;
  readonly headFileCount: number;
  readonly newFileCount: number;
  readonly baseFiles: readonly string[];
  readonly headFiles: readonly string[];
  readonly newFiles: readonly string[];
  readonly matchedMembers: readonly CloneFamilyMember[];
}

export type CloneFamilyReplicationDiagnosticCode =
  | 'clone-family-expanded'
  | 'clone-family-merged'
  | 'clone-family-split'
  | 'clone-family-ambiguous-mapping';

export interface CloneFamilyReplicationDiagnostic {
  readonly code: CloneFamilyReplicationDiagnosticCode;
  readonly baseFileCount: number;
  readonly baseFiles: readonly string[];
  readonly matchedHeadGroupCount: number;
  readonly headFiles: readonly string[];
  readonly newFiles: readonly string[];
  readonly matchedMembers: readonly CloneFamilyMember[];
}

export interface CloneFamilyReplicationResult {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly complete: boolean;
  readonly reason?: 'missing_scan_coverage';
  readonly expansions: readonly CloneFamilyExpansion[];
  readonly diagnostics: readonly CloneFamilyReplicationDiagnostic[];
}

interface CanonicalPair {
  readonly first: CloneBlock;
  readonly second: CloneBlock;
  readonly firstKey: string;
  readonly secondKey: string;
}

interface BaseFamily {
  readonly root: string;
  readonly memberKeys: readonly string[];
  readonly baseFiles: readonly string[];
  readonly firstBlock: CloneBlock;
}

interface IndexedBlockCorrespondences {
  readonly baseToHead: Map<string, CloneBlock>;
  readonly baseTouched: Set<string>;
  readonly headTouched: Set<string>;
  readonly ambiguousBase: Set<string>;
  readonly ambiguousHead: Set<string>;
}

interface IndexedFileCorrespondences {
  readonly baseToHead: Map<string, string>;
  readonly baseTouched: Set<string>;
  readonly headTouched: Set<string>;
  readonly ambiguousBase: Set<string>;
  readonly ambiguousHead: Set<string>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function compareMember(a: CloneFamilyMember, b: CloneFamilyMember): number {
  return compareBlock(a.base, b.base) || compareBlock(a.head, b.head);
}

function compareTextArrays(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = compareText(a[i]!, b[i]!);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function blockKey(block: CloneBlock): string {
  return JSON.stringify([block.path, block.start, block.end]);
}

function pairKey(firstKey: string, secondKey: string): string {
  return `${firstKey}\0${secondKey}`;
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
  readonly complete: boolean;
} {
  const row = assertRecord(snapshot);
  if (typeof row.complete !== 'boolean') throw new NormalizationError('invalid_input');
  const origin = row.origin;
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin as string))
    throw new NormalizationError('invalid_input');
  if (origin !== 'executed') throw new NormalizationError('invalid_provenance');
  const provenance = row.provenance as TrustedToolProvenance;
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  return { provenance, complete: row.complete };
}

function indexFiles(inventory: CloneFileInventory): {
  readonly files: Set<string>;
  readonly complete: boolean;
} {
  const row = assertRecord(inventory);
  if (typeof row.complete !== 'boolean' || !Array.isArray(row.files))
    throw new NormalizationError('invalid_input');
  const count = row.files.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_REPLICATION_MAX_FILES) throw new NormalizationError('size_limit');
  const files = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(row.files, i)) throw new NormalizationError('invalid_input');
    const raw = row.files[i];
    if (typeof raw !== 'string') throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(raw, 'invalid_input');
    if (files.has(path)) throw new NormalizationError('invalid_input');
    files.add(path);
  }
  return { files, complete: row.complete };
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
  if (count > CLONE_FAMILY_REPLICATION_MAX_OBSERVED_BLOCKS)
    throw new NormalizationError('size_limit');
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(observed, i)) throw new NormalizationError('invalid_input');
    const block = validateBlock(observed[i]);
    assertFileCovered(files, block.path);
    const key = blockKey(block);
    if (!blocks.has(key)) blocks.set(key, block);
  }
  return blocks;
}

function indexBlockCorrespondences(
  correspondences: readonly CloneBlockCorrespondence[] | undefined,
  baseFiles: ReadonlySet<string>,
  headFiles: ReadonlySet<string>,
): IndexedBlockCorrespondences {
  const baseToHead = new Map<string, CloneBlock>();
  const baseTouched = new Set<string>();
  const headTouched = new Set<string>();
  const ambiguousBase = new Set<string>();
  const ambiguousHead = new Set<string>();
  if (correspondences === undefined) {
    return { baseToHead, baseTouched, headTouched, ambiguousBase, ambiguousHead };
  }
  if (!Array.isArray(correspondences)) throw new NormalizationError('invalid_input');
  const count = correspondences.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_REPLICATION_MAX_CORRESPONDENCES)
    throw new NormalizationError('size_limit');

  const seenPairs = new Set<string>();
  const baseCandidates = new Map<string, Set<string>>();
  const headCandidates = new Map<string, Set<string>>();
  const headBlocks = new Map<string, CloneBlock>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(correspondences, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(correspondences[i]);
    const base = validateBlock(entry.base);
    const head = validateBlock(entry.head);
    assertFileCovered(baseFiles, base.path);
    assertFileCovered(headFiles, head.path);
    const bKey = blockKey(base);
    const hKey = blockKey(head);
    const pKey = pairKey(bKey, hKey);
    if (seenPairs.has(pKey)) continue;
    seenPairs.add(pKey);
    baseTouched.add(bKey);
    headTouched.add(hKey);
    headBlocks.set(hKey, head);

    let toHead = baseCandidates.get(bKey);
    if (!toHead) {
      toHead = new Set<string>();
      baseCandidates.set(bKey, toHead);
    }
    toHead.add(hKey);

    let toBase = headCandidates.get(hKey);
    if (!toBase) {
      toBase = new Set<string>();
      headCandidates.set(hKey, toBase);
    }
    toBase.add(bKey);
  }

  for (const [bKey, heads] of baseCandidates) {
    if (heads.size > 1) ambiguousBase.add(bKey);
  }
  for (const [hKey, bases] of headCandidates) {
    if (bases.size > 1) {
      ambiguousHead.add(hKey);
      for (const bKey of bases) ambiguousBase.add(bKey);
    }
  }
  for (const [bKey, heads] of baseCandidates) {
    if (ambiguousBase.has(bKey)) continue;
    const hKey = [...heads][0]!;
    if (ambiguousHead.has(hKey)) continue;
    baseToHead.set(bKey, headBlocks.get(hKey)!);
  }

  return { baseToHead, baseTouched, headTouched, ambiguousBase, ambiguousHead };
}

function indexFileCorrespondences(
  correspondences: readonly CloneFileCorrespondence[] | undefined,
  baseFiles: ReadonlySet<string>,
  headFiles: ReadonlySet<string>,
): IndexedFileCorrespondences {
  const baseToHead = new Map<string, string>();
  const baseTouched = new Set<string>();
  const headTouched = new Set<string>();
  const ambiguousBase = new Set<string>();
  const ambiguousHead = new Set<string>();
  if (correspondences === undefined) {
    return { baseToHead, baseTouched, headTouched, ambiguousBase, ambiguousHead };
  }
  if (!Array.isArray(correspondences)) throw new NormalizationError('invalid_input');
  const count = correspondences.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_FAMILY_REPLICATION_MAX_FILE_CORRESPONDENCES)
    throw new NormalizationError('size_limit');

  const seenPairs = new Set<string>();
  const baseCandidates = new Map<string, Set<string>>();
  const headCandidates = new Map<string, Set<string>>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(correspondences, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(correspondences[i]);
    if (typeof entry.base !== 'string' || typeof entry.head !== 'string')
      throw new NormalizationError('invalid_input');
    const base = repositoryRelativePath(entry.base, 'invalid_input');
    const head = repositoryRelativePath(entry.head, 'invalid_input');
    assertFileCovered(baseFiles, base);
    assertFileCovered(headFiles, head);
    const pKey = pairKey(base, head);
    if (seenPairs.has(pKey)) continue;
    seenPairs.add(pKey);
    baseTouched.add(base);
    headTouched.add(head);

    let toHead = baseCandidates.get(base);
    if (!toHead) {
      toHead = new Set<string>();
      baseCandidates.set(base, toHead);
    }
    toHead.add(head);

    let toBase = headCandidates.get(head);
    if (!toBase) {
      toBase = new Set<string>();
      headCandidates.set(head, toBase);
    }
    toBase.add(base);
  }

  for (const [base, heads] of baseCandidates) {
    if (heads.size > 1) ambiguousBase.add(base);
  }
  for (const [head, bases] of headCandidates) {
    if (bases.size > 1) {
      ambiguousHead.add(head);
      for (const base of bases) ambiguousBase.add(base);
    }
  }
  for (const [base, heads] of baseCandidates) {
    if (ambiguousBase.has(base)) continue;
    const head = [...heads][0]!;
    if (ambiguousHead.has(head)) continue;
    baseToHead.set(base, head);
  }

  return { baseToHead, baseTouched, headTouched, ambiguousBase, ambiguousHead };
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

function uniqueSortedPaths(blocks: Iterable<CloneBlock>): string[] {
  const paths = new Set<string>();
  for (const block of blocks) paths.add(block.path);
  return [...paths].sort(compareText);
}

/**
 * Compares trusted Tier 0 jscpd clone snapshots to identify existing clone families
 * that unambiguously expand into additional files on head, carrying forward caller-
 * supplied block and file correspondences. Separates mergers, splits, ambiguous
 * mappings, and missing scan coverage from confirmed expansion.
 */
export function detectCloneFamilyReplication(
  input: CloneFamilyReplicationInput,
): CloneFamilyReplicationResult {
  const row = assertRecord(input);
  const baseHeader = assertSnapshotHeader(row.base as CloneFamilySnapshot);
  const headHeader = assertSnapshotHeader(row.head as CloneFamilySnapshot);
  if (baseHeader.provenance.toolVersion !== headHeader.provenance.toolVersion)
    throw new NormalizationError('invalid_provenance');

  const tool = {
    name: headHeader.provenance.toolName,
    version: headHeader.provenance.toolVersion,
    tier: 0 as const,
  };

  const baseInventory = indexFiles((row.base as CloneFamilySnapshot).files);
  const headInventory = indexFiles((row.head as CloneFamilySnapshot).files);
  const basePairs = canonicalizePairs((row.base as CloneFamilySnapshot).pairs, baseInventory.files);
  const headPairs = canonicalizePairs((row.head as CloneFamilySnapshot).pairs, headInventory.files);
  const baseObserved = indexObservedBlocks(
    (row.base as CloneFamilySnapshot).observedBlocks,
    baseInventory.files,
  );
  const headObserved = indexObservedBlocks(
    (row.head as CloneFamilySnapshot).observedBlocks,
    headInventory.files,
  );
  const blockCorrs = indexBlockCorrespondences(
    row.blockCorrespondences as readonly CloneBlockCorrespondence[] | undefined,
    baseInventory.files,
    headInventory.files,
  );
  const fileCorrs = indexFileCorrespondences(
    row.fileCorrespondences as readonly CloneFileCorrespondence[] | undefined,
    baseInventory.files,
    headInventory.files,
  );

  if (
    !baseHeader.complete ||
    !headHeader.complete ||
    !baseInventory.complete ||
    !headInventory.complete
  ) {
    return {
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool,
      complete: false,
      reason: 'missing_scan_coverage',
      expansions: [],
      diagnostics: [],
    };
  }

  const baseNodes = collectNodes(basePairs, baseObserved);
  const headNodes = collectNodes(headPairs, headObserved);
  const baseGraph = buildGraph(baseNodes, basePairs);
  const headGraph = buildGraph(headNodes, headPairs);

  const baseGroups = new Map<string, string[]>();
  for (const key of baseNodes.keys()) {
    const root = baseGraph.find(key);
    let members = baseGroups.get(root);
    if (!members) {
      members = [];
      baseGroups.set(root, members);
    }
    members.push(key);
  }

  const headGroups = new Map<string, CloneBlock[]>();
  for (const [key, block] of headNodes.entries()) {
    const root = headGraph.find(key);
    let members = headGroups.get(root);
    if (!members) {
      members = [];
      headGroups.set(root, members);
    }
    members.push(block);
  }

  const baseFamilies: BaseFamily[] = [];
  for (const [root, memberKeys] of baseGroups) {
    if (memberKeys.length < 2) continue;
    const blocks = memberKeys.map((k) => baseNodes.get(k)!).sort(compareBlock);
    baseFamilies.push({
      root,
      memberKeys,
      baseFiles: uniqueSortedPaths(blocks),
      firstBlock: blocks[0]!,
    });
  }
  baseFamilies.sort(
    (a, b) =>
      compareBlock(a.firstBlock, b.firstBlock) || compareTextArrays(a.baseFiles, b.baseFiles),
  );

  interface FamilyMatch {
    readonly family: BaseFamily;
    readonly matchedHeadRoots: Set<string>;
    readonly matchedMembers: CloneFamilyMember[];
    readonly hasAmbiguousMapping: boolean;
  }

  const familyMatches: FamilyMatch[] = [];
  const headRootToBaseFamilies = new Map<string, Set<string>>();

  for (const family of baseFamilies) {
    const matchedHeadRoots = new Set<string>();
    const matchedMembers: CloneFamilyMember[] = [];
    let hasAmbiguousMapping = family.baseFiles.some((file) => fileCorrs.ambiguousBase.has(file));

    for (const bKey of family.memberKeys) {
      const baseBlock = baseNodes.get(bKey)!;
      if (blockCorrs.ambiguousBase.has(bKey)) {
        hasAmbiguousMapping = true;
        continue;
      }
      let hKey: string | undefined;
      let headBlock: CloneBlock | undefined;
      const mapped = blockCorrs.baseToHead.get(bKey);
      if (mapped) {
        const candidateKey = blockKey(mapped);
        if (headNodes.has(candidateKey)) {
          hKey = candidateKey;
          headBlock = headNodes.get(candidateKey)!;
        }
      } else if (
        !blockCorrs.baseTouched.has(bKey) &&
        !blockCorrs.headTouched.has(bKey) &&
        headNodes.has(bKey)
      ) {
        hKey = bKey;
        headBlock = headNodes.get(bKey)!;
      }
      if (hKey === undefined || headBlock === undefined) continue;
      if (blockCorrs.ambiguousHead.has(hKey)) {
        hasAmbiguousMapping = true;
        continue;
      }
      const headRoot = headGraph.find(hKey);
      matchedHeadRoots.add(headRoot);
      matchedMembers.push({ base: copyBlock(baseBlock), head: copyBlock(headBlock) });
      let baseSet = headRootToBaseFamilies.get(headRoot);
      if (!baseSet) {
        baseSet = new Set<string>();
        headRootToBaseFamilies.set(headRoot, baseSet);
      }
      baseSet.add(family.root);
    }

    matchedMembers.sort(compareMember);
    familyMatches.push({
      family,
      matchedHeadRoots,
      matchedMembers,
      hasAmbiguousMapping,
    });
  }

  const expansions: CloneFamilyExpansion[] = [];
  const diagnostics: CloneFamilyReplicationDiagnostic[] = [];

  for (const match of familyMatches) {
    const { family, matchedHeadRoots, matchedMembers } = match;
    let hasAmbiguousHeadFile = false;
    const headFileSet = new Set<string>();
    for (const headRoot of matchedHeadRoots) {
      for (const block of headGroups.get(headRoot) ?? []) {
        headFileSet.add(block.path);
        if (fileCorrs.ambiguousHead.has(block.path)) hasAmbiguousHeadFile = true;
      }
    }
    const headFiles = [...headFileSet].sort(compareText);

    if (match.hasAmbiguousMapping || hasAmbiguousHeadFile) {
      diagnostics.push({
        code: 'clone-family-ambiguous-mapping',
        baseFileCount: family.baseFiles.length,
        baseFiles: family.baseFiles,
        matchedHeadGroupCount: matchedHeadRoots.size,
        headFiles,
        newFiles: [],
        matchedMembers,
      });
      continue;
    }

    if (matchedHeadRoots.size === 0) continue;

    if (matchedHeadRoots.size >= 2) {
      diagnostics.push({
        code: 'clone-family-split',
        baseFileCount: family.baseFiles.length,
        baseFiles: family.baseFiles,
        matchedHeadGroupCount: matchedHeadRoots.size,
        headFiles,
        newFiles: [],
        matchedMembers,
      });
      continue;
    }

    const headRoot = [...matchedHeadRoots][0]!;
    const matchingBaseFamilies = headRootToBaseFamilies.get(headRoot);
    if (matchingBaseFamilies && matchingBaseFamilies.size >= 2) {
      diagnostics.push({
        code: 'clone-family-merged',
        baseFileCount: family.baseFiles.length,
        baseFiles: family.baseFiles,
        matchedHeadGroupCount: 1,
        headFiles,
        newFiles: [],
        matchedMembers,
      });
      continue;
    }

    const expectedHeadFiles = new Set<string>();
    for (const baseFile of family.baseFiles) {
      const mappedFile = fileCorrs.baseToHead.get(baseFile);
      if (mappedFile !== undefined) {
        expectedHeadFiles.add(mappedFile);
      } else if (!fileCorrs.baseTouched.has(baseFile) && !fileCorrs.headTouched.has(baseFile)) {
        expectedHeadFiles.add(baseFile);
      }
    }

    const newFiles = headFiles.filter((file) => !expectedHeadFiles.has(file));
    if (newFiles.length === 0) continue;

    expansions.push({
      code: 'clone-family-replication',
      baseFileCount: family.baseFiles.length,
      headFileCount: headFiles.length,
      newFileCount: newFiles.length,
      baseFiles: family.baseFiles,
      headFiles,
      newFiles,
      matchedMembers,
    });
    diagnostics.push({
      code: 'clone-family-expanded',
      baseFileCount: family.baseFiles.length,
      baseFiles: family.baseFiles,
      matchedHeadGroupCount: 1,
      headFiles,
      newFiles,
      matchedMembers,
    });
  }

  expansions.sort(
    (a, b) =>
      compareTextArrays(a.baseFiles, b.baseFiles) || compareTextArrays(a.headFiles, b.headFiles),
  );
  diagnostics.sort(
    (a, b) =>
      compareText(a.code, b.code) ||
      compareTextArrays(a.baseFiles, b.baseFiles) ||
      compareTextArrays(a.headFiles, b.headFiles),
  );

  return {
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tool,
    complete: true,
    expansions,
    diagnostics,
  };
}
