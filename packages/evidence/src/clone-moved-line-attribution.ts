import {
  checkedRepositoryRoot,
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
  type LineRange,
} from './changed-lines.js';
import {
  CLONE_BLOCK_MAX_PAIRS,
  type CloneBlock,
  type ClonePair,
  type MatchedCloneBlock,
} from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const CLONE_MOVED_LINE_MAX_PAIRS = CLONE_BLOCK_MAX_PAIRS;
export const CLONE_MOVED_LINE_MAX_SEGMENTS = 10_000;

/** Explicit unchanged line segment mapping where every line in base equals the corresponding line in head. */
export interface UnchangedLineSegment {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface CloneMovedLineSnapshot {
  /** False means the jscpd scan for this revision was incomplete. */
  readonly complete: boolean;
  readonly pairs: readonly ClonePair[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
  readonly repositoryRoot?: string;
}

export interface CloneMovedLineAttributionInput {
  readonly base: CloneMovedLineSnapshot;
  readonly head: CloneMovedLineSnapshot;
  readonly changedFiles: readonly ChangedFile[];
  readonly unchangedSegments: readonly UnchangedLineSegment[];
}

export interface RetainedCloneEndpointWitness {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface RetainedClonePair {
  readonly code: 'retained-duplicate-block';
  readonly first: RetainedCloneEndpointWitness;
  readonly second: RetainedCloneEndpointWitness;
}

export interface NewClonePair {
  readonly code: 'new-duplicate-block';
  readonly first: MatchedCloneBlock;
  readonly second: MatchedCloneBlock;
}

export type EndpointMappingStatus = 'exact' | 'split_non_contiguous' | 'partial' | 'none';

export type AmbiguousClonePairReason =
  | 'unmapped_endpoints'
  | 'partial_pair_mapping'
  | 'partial_endpoint_mapping'
  | 'non_contiguous_segment_mapping'
  | 'unmatched_mapped_pair';

export interface AmbiguousCloneBlock extends CloneBlock {
  readonly mappingStatus: EndpointMappingStatus;
  readonly mappedBase: CloneBlock | null;
}

export interface AmbiguousClonePair {
  readonly code: 'ambiguous-duplicate-block';
  readonly reason: AmbiguousClonePairReason;
  readonly first: AmbiguousCloneBlock;
  readonly second: AmbiguousCloneBlock;
}

export interface CloneMovedLineToolProvenance {
  readonly name: 'jscpd';
  readonly version: string;
  readonly tier: 0;
}

export type CloneMovedLineAttributionResult =
  | {
      readonly status: 'complete';
      readonly source: 'static_tool';
      readonly evidenceLevel: 'static_tool';
      readonly tool: CloneMovedLineToolProvenance;
      readonly retained: readonly RetainedClonePair[];
      readonly newPairs: readonly NewClonePair[];
      readonly ambiguous: readonly AmbiguousClonePair[];
    }
  | {
      readonly status: 'incomplete';
      readonly reason: 'incomplete_scan';
      readonly source: 'static_tool';
      readonly evidenceLevel: 'static_tool';
      readonly tool: CloneMovedLineToolProvenance;
      readonly retained: readonly [];
      readonly newPairs: readonly [];
      readonly ambiguous: readonly [];
    };

interface CanonicalPair {
  readonly key: string;
  readonly first: CloneBlock;
  readonly second: CloneBlock;
}

interface ValidatedSnapshot {
  readonly complete: boolean;
  readonly toolVersion: string;
  readonly repositoryRoot: string | undefined;
  readonly pairs: readonly CanonicalPair[];
}

interface EndpointAssessment {
  readonly block: CloneBlock;
  readonly mappingStatus: EndpointMappingStatus;
  readonly mappedBase: CloneBlock | null;
  readonly hasUnmappedChangedLine: boolean;
}

function assertRecord(value: unknown): Record<string, unknown> {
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

function pairKey(first: CloneBlock, second: CloneBlock): string {
  return JSON.stringify([
    first.path,
    first.start,
    first.end,
    second.path,
    second.start,
    second.end,
  ]);
}

function validateBlock(value: unknown, repositoryRoot: string | undefined): CloneBlock {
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
    path: repositoryRelativePath(path, 'invalid_input', repositoryRoot),
    start: start as number,
    end: end as number,
  };
}

function validateSnapshot(value: unknown): ValidatedSnapshot {
  const row = assertRecord(value);
  const complete = row.complete;
  if (typeof complete !== 'boolean') throw new NormalizationError('invalid_input');

  const repositoryRoot = checkedRepositoryRoot(
    row.repositoryRoot as string | undefined,
    'invalid_input',
  );

  const origin = row.origin;
  if (origin !== 'executed' && origin !== 'caller_claimed' && origin !== 'model_inferred')
    throw new NormalizationError('invalid_input');
  if (origin !== 'executed') throw new NormalizationError('invalid_provenance');

  const rawProvenance = row.provenance as TrustedToolProvenance;
  assertProvenance(rawProvenance);
  const provenance: TrustedToolProvenance = {
    toolName: rawProvenance.toolName,
    toolVersion: rawProvenance.toolVersion,
    tier: rawProvenance.tier,
  };
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');

  const rawPairs = row.pairs;
  if (!Array.isArray(rawPairs)) throw new NormalizationError('invalid_input');
  const count = rawPairs.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_MOVED_LINE_MAX_PAIRS) throw new NormalizationError('size_limit');

  const unique = new Map<string, CanonicalPair>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(rawPairs, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(rawPairs[i]);
    let first = validateBlock(entry.first, repositoryRoot);
    let second = validateBlock(entry.second, repositoryRoot);
    const ordering = compareBlock(first, second);
    if (ordering === 0) throw new NormalizationError('invalid_input');
    if (ordering > 0) [first, second] = [second, first];
    const key = pairKey(first, second);
    if (!unique.has(key)) unique.set(key, { key, first, second });
  }

  const pairs = [...unique.values()].sort(
    (a, b) => compareBlock(a.first, b.first) || compareBlock(a.second, b.second),
  );
  return { complete, toolVersion: provenance.toolVersion, repositoryRoot, pairs };
}

function indexCoalescedSegments(
  rawSegments: unknown,
  baseRoot: string | undefined,
  headRoot: string | undefined,
): Map<string, readonly UnchangedLineSegment[]> {
  if (!Array.isArray(rawSegments)) throw new NormalizationError('invalid_input');
  const count = rawSegments.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_MOVED_LINE_MAX_SEGMENTS) throw new NormalizationError('size_limit');

  const byBasePath = new Map<string, UnchangedLineSegment[]>();
  const byHeadPath = new Map<string, UnchangedLineSegment[]>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(rawSegments, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(rawSegments[i]);
    const base = validateBlock(entry.base, baseRoot);
    const head = validateBlock(entry.head, headRoot);
    if (base.end - base.start !== head.end - head.start)
      throw new NormalizationError('invalid_input');
    const segment: UnchangedLineSegment = { base, head };
    let baseList = byBasePath.get(base.path);
    if (!baseList) {
      baseList = [];
      byBasePath.set(base.path, baseList);
    }
    baseList.push(segment);

    let headList = byHeadPath.get(head.path);
    if (!headList) {
      headList = [];
      byHeadPath.set(head.path, headList);
    }
    headList.push(segment);
  }

  for (const segments of byBasePath.values()) {
    segments.sort((a, b) => a.base.start - b.base.start || a.base.end - b.base.end);
    for (let i = 1; i < segments.length; i++) {
      if (segments[i]!.base.start <= segments[i - 1]!.base.end)
        throw new NormalizationError('invalid_input');
    }
  }

  const coalescedByHeadPath = new Map<string, readonly UnchangedLineSegment[]>();
  for (const [path, segments] of byHeadPath.entries()) {
    segments.sort((a, b) => a.head.start - b.head.start || a.head.end - b.head.end);
    const coalesced: UnchangedLineSegment[] = [];
    for (const segment of segments) {
      const previous = coalesced.at(-1);
      if (previous) {
        if (segment.head.start <= previous.head.end) throw new NormalizationError('invalid_input');
        if (
          previous.base.path === segment.base.path &&
          previous.head.end + 1 === segment.head.start &&
          previous.base.end < segment.base.start &&
          previous.base.end + 1 === segment.base.start
        ) {
          coalesced[coalesced.length - 1] = {
            base: { path: previous.base.path, start: previous.base.start, end: segment.base.end },
            head: { path: previous.head.path, start: previous.head.start, end: segment.head.end },
          };
          continue;
        }
      }
      coalesced.push(segment);
    }
    coalescedByHeadPath.set(path, coalesced);
  }

  return coalescedByHeadPath;
}

function overlapsRange(ranges: readonly LineRange[], start: number, end: number): boolean {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (ranges[mid]!.end < start) low = mid + 1;
    else high = mid;
  }
  return low < ranges.length && ranges[low]!.start <= end;
}

function hasUncoveredChangedLine(
  changedRanges: readonly LineRange[],
  block: CloneBlock,
  covered: readonly LineRange[],
): boolean {
  if (changedRanges.length === 0) return false;
  let cursor = block.start;
  for (const range of covered) {
    if (cursor < range.start && overlapsRange(changedRanges, cursor, range.start - 1)) return true;
    if (range.end >= block.end) return false;
    cursor = range.end + 1;
  }
  return overlapsRange(changedRanges, cursor, block.end);
}

function assessEndpoint(
  block: CloneBlock,
  segmentsByHeadPath: ReadonlyMap<string, readonly UnchangedLineSegment[]>,
  changedIndex: ChangedLineIndex,
): EndpointAssessment {
  const segments = segmentsByHeadPath.get(block.path) ?? [];
  const changedRanges = changedIndex.get(block.path) ?? [];
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (segments[mid]!.head.end < block.start) low = mid + 1;
    else high = mid;
  }

  const covered: LineRange[] = [];
  let singleCovering: UnchangedLineSegment | null = null;
  for (let i = low; i < segments.length; i++) {
    const segment = segments[i]!;
    if (segment.head.start > block.end) break;
    const clippedStart = Math.max(block.start, segment.head.start);
    const clippedEnd = Math.min(block.end, segment.head.end);
    covered.push({ start: clippedStart, end: clippedEnd });
    if (
      covered.length === 1 &&
      segment.head.start <= block.start &&
      block.end <= segment.head.end
    ) {
      singleCovering = segment;
    } else {
      singleCovering = null;
    }
  }

  if (singleCovering !== null) {
    const mappedBase: CloneBlock = {
      path: singleCovering.base.path,
      start: singleCovering.base.start + (block.start - singleCovering.head.start),
      end: singleCovering.base.start + (block.end - singleCovering.head.start),
    };
    return {
      block,
      mappingStatus: 'exact',
      mappedBase,
      hasUnmappedChangedLine: false,
    };
  }

  if (covered.length === 0) {
    return {
      block,
      mappingStatus: 'none',
      mappedBase: null,
      hasUnmappedChangedLine: overlapsRange(changedRanges, block.start, block.end),
    };
  }

  let fullyCovered =
    covered[0]!.start === block.start && covered[covered.length - 1]!.end === block.end;
  if (fullyCovered) {
    for (let i = 1; i < covered.length; i++) {
      if (covered[i - 1]!.end + 1 !== covered[i]!.start) {
        fullyCovered = false;
        break;
      }
    }
  }

  if (fullyCovered) {
    return {
      block,
      mappingStatus: 'split_non_contiguous',
      mappedBase: null,
      hasUnmappedChangedLine: false,
    };
  }

  return {
    block,
    mappingStatus: 'partial',
    mappedBase: null,
    hasUnmappedChangedLine: hasUncoveredChangedLine(changedRanges, block, covered),
  };
}

function ambiguousReason(
  first: EndpointMappingStatus,
  second: EndpointMappingStatus,
): AmbiguousClonePairReason {
  if (first === 'exact' && second === 'exact') return 'unmatched_mapped_pair';
  if (first === 'split_non_contiguous' || second === 'split_non_contiguous')
    return 'non_contiguous_segment_mapping';
  if (first === 'partial' || second === 'partial') return 'partial_endpoint_mapping';
  if (first === 'exact' || second === 'exact') return 'partial_pair_mapping';
  return 'unmapped_endpoints';
}

function copyBlock(block: CloneBlock): CloneBlock {
  return { path: block.path, start: block.start, end: block.end };
}

/**
 * Attributes jscpd clone pairs across revisions using explicit unchanged line segment mappings.
 * Separates proven retained duplicates, new changed-line pairs, and ambiguous partial mappings
 * without parsing source text or inferring unchanged content from equal lengths.
 */
export function attributeMovedClonePairs(
  input: CloneMovedLineAttributionInput,
): CloneMovedLineAttributionResult {
  const row = assertRecord(input);
  const base = validateSnapshot(row.base);
  const head = validateSnapshot(row.head);
  if (base.toolVersion !== head.toolVersion) throw new NormalizationError('invalid_provenance');

  const changedIndex = indexChangedLines(row.changedFiles as readonly ChangedFile[]);
  const segmentsByHeadPath = indexCoalescedSegments(
    row.unchangedSegments,
    base.repositoryRoot,
    head.repositoryRoot,
  );

  const tool: CloneMovedLineToolProvenance = {
    name: 'jscpd',
    version: head.toolVersion,
    tier: 0,
  };

  if (!base.complete || !head.complete) {
    return {
      status: 'incomplete',
      reason: 'incomplete_scan',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool,
      retained: [],
      newPairs: [],
      ambiguous: [],
    };
  }

  const basePairKeys = new Set<string>(base.pairs.map((pair) => pair.key));
  const retained: RetainedClonePair[] = [];
  const newPairs: NewClonePair[] = [];
  const ambiguous: AmbiguousClonePair[] = [];

  for (const pair of head.pairs) {
    const first = assessEndpoint(pair.first, segmentsByHeadPath, changedIndex);
    const second = assessEndpoint(pair.second, segmentsByHeadPath, changedIndex);

    if (first.mappingStatus === 'exact' && second.mappingStatus === 'exact') {
      const firstBase = first.mappedBase!;
      const secondBase = second.mappedBase!;
      const [canonBaseFirst, canonBaseSecond] =
        compareBlock(firstBase, secondBase) <= 0
          ? [firstBase, secondBase]
          : [secondBase, firstBase];
      if (basePairKeys.has(pairKey(canonBaseFirst, canonBaseSecond))) {
        retained.push({
          code: 'retained-duplicate-block',
          first: { base: copyBlock(firstBase), head: copyBlock(first.block) },
          second: { base: copyBlock(secondBase), head: copyBlock(second.block) },
        });
        continue;
      }
      ambiguous.push({
        code: 'ambiguous-duplicate-block',
        reason: 'unmatched_mapped_pair',
        first: {
          ...copyBlock(first.block),
          mappingStatus: first.mappingStatus,
          mappedBase: copyBlock(firstBase),
        },
        second: {
          ...copyBlock(second.block),
          mappingStatus: second.mappingStatus,
          mappedBase: copyBlock(secondBase),
        },
      });
      continue;
    }

    if (first.hasUnmappedChangedLine || second.hasUnmappedChangedLine) {
      newPairs.push({
        code: 'new-duplicate-block',
        first: { ...copyBlock(first.block), overlapsChangedLines: first.hasUnmappedChangedLine },
        second: { ...copyBlock(second.block), overlapsChangedLines: second.hasUnmappedChangedLine },
      });
      continue;
    }

    ambiguous.push({
      code: 'ambiguous-duplicate-block',
      reason: ambiguousReason(first.mappingStatus, second.mappingStatus),
      first: {
        ...copyBlock(first.block),
        mappingStatus: first.mappingStatus,
        mappedBase: first.mappedBase ? copyBlock(first.mappedBase) : null,
      },
      second: {
        ...copyBlock(second.block),
        mappingStatus: second.mappingStatus,
        mappedBase: second.mappedBase ? copyBlock(second.mappedBase) : null,
      },
    });
  }

  return {
    status: 'complete',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tool,
    retained,
    newPairs,
    ambiguous,
  };
}
