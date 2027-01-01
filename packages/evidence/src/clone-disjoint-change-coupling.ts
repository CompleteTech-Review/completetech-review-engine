import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
  type LineRange,
} from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface CloneDisjointChangeCouplingInput {
  readonly pairs: readonly ClonePair[];
  readonly changedFiles: readonly ChangedFile[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
}

export interface DisjointChangeBlock extends CloneBlock {
  readonly changedRanges: readonly LineRange[];
  readonly changedOffsets: readonly LineRange[];
}

export interface DisjointChangeCouplingCue {
  readonly cue: 'disjoint-change-coupling';
  readonly first: DisjointChangeBlock;
  readonly second: DisjointChangeBlock;
}

export interface UnassessedClonePair {
  readonly reason: 'unequal_span_length';
  readonly first: CloneBlock;
  readonly second: CloneBlock;
}

export interface CloneDisjointChangeCouplingResult {
  readonly source: 'static_tool' | 'model';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly tool: { readonly name: 'jscpd'; readonly version: string; readonly tier: 0 };
  readonly cues: readonly DisjointChangeCouplingCue[];
  readonly unassessed: readonly UnassessedClonePair[];
}

function invalid(): never {
  throw new NormalizationError('invalid_input');
}

function normalizeBlock(value: CloneBlock): CloneBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { path, start, end } = value;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    return invalid();
  return { path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start || a.end - b.end;
}

function intersectRanges(index: ChangedLineIndex, block: CloneBlock): readonly LineRange[] {
  const ranges = index.get(block.path);
  if (!ranges || ranges.length === 0) return [];
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle]!.end < block.start) low = middle + 1;
    else high = middle;
  }
  const result: LineRange[] = [];
  for (let i = low; i < ranges.length; i++) {
    const range = ranges[i]!;
    if (range.start > block.end) break;
    result.push({
      start: Math.max(block.start, range.start),
      end: Math.min(block.end, range.end),
    });
  }
  return result;
}

function toOffsets(ranges: readonly LineRange[], blockStart: number): readonly LineRange[] {
  return ranges.map((range) => ({
    start: range.start - blockStart,
    end: range.end - blockStart,
  }));
}

function rangesOverlap(left: readonly LineRange[], right: readonly LineRange[]): boolean {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i]!;
    const b = right[j]!;
    if (a.end < b.start) i++;
    else if (b.end < a.start) j++;
    else return true;
  }
  return false;
}

/**
 * Finds verified equal-length jscpd clone pairs where both copies overlap changed lines
 * but their changed intervals occupy disjoint relative line offsets.
 *
 * This produces a static review cue only; it does not claim semantic divergence or
 * modify clone scoring. Unequal-length pairs are reported separately as unassessed.
 */
export function findDisjointChangeCoupling(
  input: CloneDisjointChangeCouplingInput,
): CloneDisjointChangeCouplingResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { pairs, changedFiles, provenance, origin } = input;
  if (!Array.isArray(pairs)) return invalid();
  const count = pairs.length;
  if (!Number.isSafeInteger(count) || count < 0) return invalid();
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin)) return invalid();
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');

  const index = indexChangedLines(changedFiles);
  const unique = new Map<string, readonly [CloneBlock, CloneBlock]>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(pairs, i)) return invalid();
    const pair = pairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return invalid();
    let first = normalizeBlock(pair.first);
    let second = normalizeBlock(pair.second);
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    const key = JSON.stringify([
      first.path,
      first.start,
      first.end,
      second.path,
      second.start,
      second.end,
    ]);
    if (!unique.has(key)) unique.set(key, [first, second]);
  }

  const cues: DisjointChangeCouplingCue[] = [];
  const unassessed: UnassessedClonePair[] = [];
  for (const [first, second] of unique.values()) {
    if (first.end - first.start !== second.end - second.start) {
      unassessed.push({ reason: 'unequal_span_length', first, second });
      continue;
    }
    const firstRanges = intersectRanges(index, first);
    const secondRanges = intersectRanges(index, second);
    if (firstRanges.length === 0 || secondRanges.length === 0) continue;
    const firstOffsets = toOffsets(firstRanges, first.start);
    const secondOffsets = toOffsets(secondRanges, second.start);
    if (rangesOverlap(firstOffsets, secondOffsets)) continue;
    cues.push({
      cue: 'disjoint-change-coupling',
      first: { ...first, changedRanges: firstRanges, changedOffsets: firstOffsets },
      second: { ...second, changedRanges: secondRanges, changedOffsets: secondOffsets },
    });
  }

  const order = (
    a: { readonly first: CloneBlock; readonly second: CloneBlock },
    b: { readonly first: CloneBlock; readonly second: CloneBlock },
  ) => compareBlock(a.first, b.first) || compareBlock(a.second, b.second);
  cues.sort(order);
  unassessed.sort(order);

  return {
    source: origin === 'executed' ? 'static_tool' : 'model',
    evidenceLevel: origin === 'executed' ? 'static_tool' : 'model_inferred',
    tool: { name: 'jscpd', version: provenance.toolVersion, tier: 0 },
    cues,
    unassessed,
  };
}
