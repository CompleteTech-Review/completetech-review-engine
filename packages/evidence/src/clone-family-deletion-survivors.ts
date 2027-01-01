import { indexChangedLines, repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const CLONE_DELETION_MAX_FILES = 5000;
export const CLONE_DELETION_MAX_OBSERVED_BLOCKS = 4000;
export const CLONE_DELETION_MAX_CORRESPONDENCES = 4000;

export interface CloneDeletionFileInventory {
  readonly complete: boolean;
  readonly files: readonly string[];
}

export interface CloneFamilyDeletionSnapshot {
  readonly complete: boolean;
  readonly pairs: readonly ClonePair[];
  readonly files: CloneDeletionFileInventory;
  readonly observedBlocks?: readonly CloneBlock[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
}

export interface CloneDeletionCorrespondence {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface CloneFamilyDeletionDiagnostic {
  readonly code: 'clone-family-deletion-survivors';
  readonly removedBlocks: readonly CloneBlock[];
  readonly survivors: readonly CloneBlock[];
}

export interface CloneFamilyDeletionSurvivorsResult {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly evidenceCeiling: 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly CloneFamilyDeletionDiagnostic[];
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function key(block: CloneBlock): string {
  return JSON.stringify([block.path, block.start, block.end]);
}

function validateBlock(value: unknown): CloneBlock {
  const row = record(value);
  if (
    typeof row.path !== 'string' ||
    !Number.isSafeInteger(row.start) ||
    !Number.isSafeInteger(row.end) ||
    (row.start as number) < 1 ||
    (row.end as number) < (row.start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    path: repositoryRelativePath(row.path, 'invalid_input'),
    start: row.start as number,
    end: row.end as number,
  };
}

function snapshotHeader(snapshot: CloneFamilyDeletionSnapshot): TrustedToolProvenance {
  const row = record(snapshot);
  if (row.complete !== true) throw new NormalizationError('invalid_input');
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(row.origin as string))
    throw new NormalizationError('invalid_input');
  if (row.origin !== 'executed') throw new NormalizationError('invalid_provenance');
  const provenance = row.provenance as TrustedToolProvenance;
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  return provenance;
}

function indexFiles(inventory: CloneDeletionFileInventory): Set<string> {
  const row = record(inventory);
  if (row.complete !== true || !Array.isArray(row.files))
    throw new NormalizationError('invalid_input');
  if (row.files.length > CLONE_DELETION_MAX_FILES) throw new NormalizationError('size_limit');
  const files = new Set<string>();
  for (let i = 0; i < row.files.length; i++) {
    if (!Object.hasOwn(row.files, i) || typeof row.files[i] !== 'string')
      throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(row.files[i] as string, 'invalid_input');
    if (files.has(path)) throw new NormalizationError('invalid_input');
    files.add(path);
  }
  return files;
}

function indexBlocks(
  blocks: readonly CloneBlock[] | undefined,
  files: ReadonlySet<string>,
): Map<string, CloneBlock> {
  const result = new Map<string, CloneBlock>();
  if (blocks === undefined) return result;
  if (!Array.isArray(blocks)) throw new NormalizationError('invalid_input');
  if (blocks.length > CLONE_DELETION_MAX_OBSERVED_BLOCKS)
    throw new NormalizationError('size_limit');
  for (let i = 0; i < blocks.length; i++) {
    if (!Object.hasOwn(blocks, i)) throw new NormalizationError('invalid_input');
    const block = validateBlock(blocks[i]);
    if (!files.has(block.path)) throw new NormalizationError('invalid_input');
    result.set(key(block), block);
  }
  return result;
}

class Components {
  private readonly parent = new Map<string, string>();
  add(value: string): void {
    if (!this.parent.has(value)) this.parent.set(value, value);
  }
  find(value: string): string {
    let root = value;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    let current = value;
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
    const left = this.find(a);
    const right = this.find(b);
    if (left !== right) this.parent.set(right, left);
  }
}

function canonicalPairs(pairs: readonly ClonePair[], files: ReadonlySet<string>): ClonePair[] {
  if (!Array.isArray(pairs)) throw new NormalizationError('invalid_input');
  if (pairs.length > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  const unique = new Map<string, ClonePair>();
  for (let i = 0; i < pairs.length; i++) {
    if (!Object.hasOwn(pairs, i)) throw new NormalizationError('invalid_input');
    const row = record(pairs[i]);
    let first = validateBlock(row.first);
    let second = validateBlock(row.second);
    if (!files.has(first.path) || !files.has(second.path))
      throw new NormalizationError('invalid_input');
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    unique.set(JSON.stringify([key(first), key(second)]), { first, second });
  }
  return [...unique.values()];
}

function overlapsChanged(
  changed: ReturnType<typeof indexChangedLines>,
  block: CloneBlock,
): boolean {
  return (changed.get(block.path) ?? []).some(
    (range) => range.start <= block.end && block.start <= range.end,
  );
}

/** Reports changed deletions from complete clone scans when equivalent family copies remain. */
export function detectCloneFamilyDeletionSurvivors(input: {
  readonly base: CloneFamilyDeletionSnapshot;
  readonly head: CloneFamilyDeletionSnapshot;
  /** Inclusive base-side line ranges from the reviewed diff, including deleted lines. */
  readonly changedBaseFiles: readonly ChangedFile[];
  readonly correspondences?: readonly CloneDeletionCorrespondence[];
}): CloneFamilyDeletionSurvivorsResult {
  const baseProvenance = snapshotHeader(input.base);
  const headProvenance = snapshotHeader(input.head);
  if (baseProvenance.toolVersion !== headProvenance.toolVersion)
    throw new NormalizationError('invalid_provenance');
  const baseFiles = indexFiles(input.base.files);
  const headFiles = indexFiles(input.head.files);
  const changed = indexChangedLines(input.changedBaseFiles);
  const basePairs = canonicalPairs(input.base.pairs, baseFiles);
  const headPairs = canonicalPairs(input.head.pairs, headFiles);
  const baseObserved = indexBlocks(input.base.observedBlocks, baseFiles);
  const headObserved = indexBlocks(input.head.observedBlocks, headFiles);
  const baseNodes = new Map<string, CloneBlock>(baseObserved);
  for (const pair of basePairs) {
    baseNodes.set(key(pair.first), pair.first);
    baseNodes.set(key(pair.second), pair.second);
  }
  const headNodes = new Map<string, CloneBlock>(headObserved);
  for (const pair of headPairs) {
    headNodes.set(key(pair.first), pair.first);
    headNodes.set(key(pair.second), pair.second);
  }

  const baseGraph = new Components();
  for (const pair of basePairs) baseGraph.union(key(pair.first), key(pair.second));
  const familyMembers = new Map<string, CloneBlock[]>();
  for (const pair of basePairs) {
    for (const block of [pair.first, pair.second]) {
      const root = baseGraph.find(key(block));
      const members = familyMembers.get(root) ?? [];
      if (!members.some((member) => key(member) === key(block))) members.push(block);
      familyMembers.set(root, members);
    }
  }

  const correspondences = input.correspondences ?? [];
  if (!Array.isArray(correspondences)) throw new NormalizationError('invalid_input');
  if (correspondences.length > CLONE_DELETION_MAX_CORRESPONDENCES)
    throw new NormalizationError('size_limit');
  const baseToHead = new Map<string, CloneBlock>();
  const mappedHead = new Set<string>();
  for (let i = 0; i < correspondences.length; i++) {
    if (!Object.hasOwn(correspondences, i)) throw new NormalizationError('invalid_input');
    const row = record(correspondences[i]);
    const base = validateBlock(row.base);
    const head = validateBlock(row.head);
    if (!baseFiles.has(base.path) || !headFiles.has(head.path))
      throw new NormalizationError('invalid_input');
    if (baseToHead.has(key(base)) || mappedHead.has(key(head)))
      throw new NormalizationError('invalid_input');
    baseToHead.set(key(base), head);
    mappedHead.add(key(head));
  }

  const diagnostics: CloneFamilyDeletionDiagnostic[] = [];
  for (const members of familyMembers.values()) {
    const removed: CloneBlock[] = [];
    const survivors = new Map<string, CloneBlock>();
    for (const base of members) {
      const baseKey = key(base);
      const mapped = baseToHead.get(baseKey);
      // Without an explicit correspondence, identical coordinates are accepted only
      // when the base range was outside every changed hunk (a validated unchanged range).
      const candidate =
        mapped ?? (!mappedHead.has(baseKey) && !overlapsChanged(changed, base) ? base : undefined);
      if (candidate && headNodes.has(key(candidate)))
        survivors.set(key(candidate), headNodes.get(key(candidate))!);
      else if (overlapsChanged(changed, base)) removed.push(base);
    }
    if (!removed.length || !survivors.size) continue;
    diagnostics.push({
      code: 'clone-family-deletion-survivors',
      removedBlocks: removed.sort(compareBlock),
      survivors: [...survivors.values()].sort(compareBlock),
    });
  }
  diagnostics.sort((a, b) => compareBlock(a.removedBlocks[0]!, b.removedBlocks[0]!));
  return {
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    evidenceCeiling: 'static_tool',
    tool: { name: headProvenance.toolName, version: headProvenance.toolVersion, tier: 0 },
    diagnostics,
  };
}
