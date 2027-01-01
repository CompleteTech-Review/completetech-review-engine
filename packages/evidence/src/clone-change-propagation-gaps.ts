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

export const CLONE_CHANGE_PROPAGATION_MAX_GAPS = 10_000;

export interface CloneChangePropagationGap {
  readonly changedSide: 'first' | 'second';
  /** Inclusive 0-based relative offsets within both equal-length blocks. */
  readonly offset: LineRange;
  readonly first: CloneBlock;
  readonly second: CloneBlock;
}

export interface CloneChangePropagationCandidate {
  readonly code: 'clone-change-propagation-gap-candidate';
  readonly first: CloneBlock;
  readonly second: CloneBlock;
  readonly gaps: readonly CloneChangePropagationGap[];
}

export type CloneChangePropagationInconclusiveReason = 'unequal_length' | 'ambiguous_mapping';

export interface CloneChangePropagationInconclusive {
  readonly first: CloneBlock;
  readonly second: CloneBlock;
  readonly reason: CloneChangePropagationInconclusiveReason;
}

export interface CloneChangePropagationResult {
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly candidates: readonly CloneChangePropagationCandidate[];
  readonly inconclusive: readonly CloneChangePropagationInconclusive[];
}

function normalizeBlock(value: CloneBlock): CloneBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  const { path, start, end } = value;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    throw new NormalizationError('invalid_input');
  return { path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start || a.end - b.end;
}

function coalesceRanges(ranges: readonly LineRange[]): LineRange[] {
  if (ranges.length <= 1) return [...ranges];
  const merged: LineRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** Maps overlapping changed-line intervals to sorted, disjoint 0-based relative block offsets. */
function relativeChangedOffsets(index: ChangedLineIndex, block: CloneBlock): LineRange[] {
  const ranges = index.get(block.path);
  if (!ranges || ranges.length === 0) return [];
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle]!.end < block.start) low = middle + 1;
    else high = middle;
  }
  const offsets: LineRange[] = [];
  for (let i = low; i < ranges.length; i++) {
    const range = ranges[i]!;
    if (range.start > block.end) break;
    offsets.push({
      start: Math.max(range.start, block.start) - block.start,
      end: Math.min(range.end, block.end) - block.start,
    });
  }
  return offsets;
}

/** Computes sorted, coalesced intervals present in source but not in exclude without expanding lines. */
function subtractRanges(source: readonly LineRange[], exclude: readonly LineRange[]): LineRange[] {
  const result: LineRange[] = [];
  let j = 0;
  for (const segment of source) {
    let cursor = segment.start;
    while (j < exclude.length && exclude[j]!.end < cursor) j++;
    let k = j;
    while (k < exclude.length && exclude[k]!.start <= segment.end) {
      const excluded = exclude[k]!;
      if (excluded.start > cursor) {
        result.push({ start: cursor, end: excluded.start - 1 });
      }
      cursor = Math.max(cursor, excluded.end + 1);
      if (cursor > segment.end) break;
      k++;
    }
    if (cursor <= segment.end) {
      result.push({ start: cursor, end: segment.end });
    }
  }
  return coalesceRanges(result);
}

function toGap(
  changedSide: 'first' | 'second',
  offset: LineRange,
  first: CloneBlock,
  second: CloneBlock,
): CloneChangePropagationGap {
  return {
    changedSide,
    offset,
    first: {
      path: first.path,
      start: first.start + offset.start,
      end: first.start + offset.end,
    },
    second: {
      path: second.path,
      start: second.start + offset.start,
      end: second.start + offset.end,
    },
  };
}

/**
 * Compares corresponding edits within supplied equal-length clone blocks.
 * Reports review candidates for relative offsets changed on only one side when both copies
 * have edits; does not claim edits should be identical. Provenance and origin must come
 * from a trusted caller.
 */
export function compareCloneChangePropagationGaps(
  pairs: readonly ClonePair[],
  changedFiles: readonly ChangedFile[],
  provenance: TrustedToolProvenance,
  origin: JsonEvidenceOrigin,
): CloneChangePropagationResult {
  if (!Array.isArray(pairs)) throw new NormalizationError('invalid_input');
  const count = pairs.length;
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin))
    throw new NormalizationError('invalid_input');
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');

  const tool = { name: provenance.toolName, version: provenance.toolVersion, tier: 0 as const };
  const changed = indexChangedLines(changedFiles);

  const uniquePairs = new Map<string, readonly [CloneBlock, CloneBlock]>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(pairs, i)) throw new NormalizationError('invalid_input');
    const pair = pairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair))
      throw new NormalizationError('invalid_input');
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
    uniquePairs.set(key, [first, second]);
  }

  const orderedPairs = [...uniquePairs.values()].sort(
    ([aFirst, aSecond], [bFirst, bSecond]) =>
      compareBlock(aFirst, bFirst) || compareBlock(aSecond, bSecond),
  );

  const candidates: CloneChangePropagationCandidate[] = [];
  const inconclusive: CloneChangePropagationInconclusive[] = [];
  let totalGaps = 0;

  for (const [first, second] of orderedPairs) {
    if (first.path === second.path && second.start <= first.end) {
      inconclusive.push({ first, second, reason: 'ambiguous_mapping' });
      continue;
    }
    const firstLength = first.end - first.start + 1;
    const secondLength = second.end - second.start + 1;
    if (firstLength !== secondLength) {
      inconclusive.push({ first, second, reason: 'unequal_length' });
      continue;
    }

    const firstOffsets = relativeChangedOffsets(changed, first);
    const secondOffsets = relativeChangedOffsets(changed, second);
    if (firstOffsets.length === 0 || secondOffsets.length === 0) continue;

    const firstOnly = subtractRanges(firstOffsets, secondOffsets);
    const secondOnly = subtractRanges(secondOffsets, firstOffsets);
    if (firstOnly.length === 0 && secondOnly.length === 0) continue;

    totalGaps += firstOnly.length + secondOnly.length;
    if (totalGaps > CLONE_CHANGE_PROPAGATION_MAX_GAPS) {
      throw new NormalizationError('size_limit');
    }

    const gaps: CloneChangePropagationGap[] = [
      ...firstOnly.map((offset) => toGap('first', offset, first, second)),
      ...secondOnly.map((offset) => toGap('second', offset, first, second)),
    ].sort(
      (a, b) =>
        a.offset.start - b.offset.start ||
        a.offset.end - b.offset.end ||
        (a.changedSide < b.changedSide ? -1 : a.changedSide > b.changedSide ? 1 : 0),
    );

    candidates.push({
      code: 'clone-change-propagation-gap-candidate',
      first,
      second,
      gaps,
    });
  }

  return {
    source: origin === 'executed' ? 'static_tool' : 'model',
    evidenceLevel: origin === 'executed' ? 'static_tool' : 'model_inferred',
    tool,
    candidates,
    inconclusive,
  };
}
