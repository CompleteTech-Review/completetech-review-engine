import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type LineRange,
} from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import type { CloneBlockGrowthSettings } from './clone-block-growth.js';
import { NormalizationError } from './sarif.js';

export const CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE = 16;
export const CLONE_CHANGED_LINE_DEPTH_MAX_CORRESPONDENCES = 5000;

export interface CloneChangedLineDepthSnapshot {
  readonly settings: CloneBlockGrowthSettings;
  readonly coverage: 'complete' | 'unavailable';
  readonly pairs: readonly ClonePair[];
}

export interface CloneChangedLineDepthRange {
  readonly start: number;
  readonly end: number;
  /** Number of distinct peer blocks participating with every line in this range. */
  readonly depth: number;
  /** Sorted, distinct peer locations bounded by maxPeersPerRange. */
  readonly peers: readonly CloneBlock[];
  /** Number of distinct peer locations omitted from `peers` due to the bound. */
  readonly omittedPeerCount: number;
}

export interface CloneChangedLineDepthFile {
  readonly path: string;
  readonly ranges: readonly CloneChangedLineDepthRange[];
}

export interface CloneChangedLineDepthInput {
  readonly snapshot: CloneChangedLineDepthSnapshot | undefined;
  readonly changedFiles: readonly ChangedFile[] | undefined;
  readonly maxPeersPerRange?: number;
}

export type CloneChangedLineDepthResult =
  | {
      readonly status: 'complete';
      readonly evidenceCeiling: 'static_tool';
      readonly settings: CloneBlockGrowthSettings;
      readonly maxPeersPerRange: number;
      readonly files: readonly CloneChangedLineDepthFile[];
    }
  | {
      readonly status: 'incomplete';
      readonly reason: 'unavailable_scan';
      readonly evidenceCeiling: 'static_tool';
      readonly maxPeersPerRange: number;
      readonly files: readonly [];
    };

export interface CloneLineCorrespondence {
  readonly basePath: string;
  readonly baseStart: number;
  readonly headPath: string;
  readonly headStart: number;
  /** Number of consecutive lines mapped 1:1 from baseStart to headStart. */
  readonly lineCount: number;
}

export interface CloneChangedLineDepthComparisonInput {
  readonly base: CloneChangedLineDepthSnapshot | undefined;
  readonly head: CloneChangedLineDepthSnapshot | undefined;
  readonly changedFiles: readonly ChangedFile[] | undefined;
  readonly correspondences: readonly CloneLineCorrespondence[];
  readonly maxPeersPerRange?: number;
}

export interface CloneChangedLineDepthDeltaRange {
  readonly headPath: string;
  readonly headStart: number;
  readonly headEnd: number;
  readonly basePath: string;
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly baseDepth: number;
  readonly headDepth: number;
  readonly delta: number;
  readonly headPeers: readonly CloneBlock[];
  readonly headOmittedPeerCount: number;
}

export type CloneChangedLineDepthComparisonResult =
  | {
      readonly status: 'comparable';
      readonly evidenceCeiling: 'static_tool';
      readonly settings: CloneBlockGrowthSettings;
      readonly maxPeersPerRange: number;
      readonly changes: readonly CloneChangedLineDepthDeltaRange[];
    }
  | {
      readonly status: 'incomparable';
      readonly reason: 'unavailable_scan' | 'detector_settings_mismatch';
      readonly evidenceCeiling: 'static_tool';
      readonly maxPeersPerRange: number;
      readonly changes: readonly [];
    };

interface SweepSegment {
  readonly start: number;
  readonly end: number;
  readonly depth: number;
  readonly peers: readonly CloneBlock[];
  readonly omittedPeerCount: number;
}

function invalid(): never {
  throw new NormalizationError('invalid_input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function blockKey(block: CloneBlock): string {
  return JSON.stringify([block.path, block.start, block.end]);
}

function normalizeBlock(value: CloneBlock): CloneBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { path, start, end } = value;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    end >= Number.MAX_SAFE_INTEGER
  ) {
    return invalid();
  }
  return { path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

function normalizeSettings(settings: CloneBlockGrowthSettings): {
  readonly key: string;
  readonly value: CloneBlockGrowthSettings;
} {
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    settings.toolName !== 'jscpd' ||
    typeof settings.toolVersion !== 'string' ||
    !settings.toolVersion ||
    typeof settings.settingsFingerprint !== 'string' ||
    !settings.settingsFingerprint
  ) {
    return invalid();
  }
  const value: CloneBlockGrowthSettings = {
    toolName: 'jscpd',
    toolVersion: settings.toolVersion,
    settingsFingerprint: settings.settingsFingerprint,
  };
  return {
    key: JSON.stringify([value.toolName, value.toolVersion, value.settingsFingerprint]),
    value,
  };
}

function normalizeMaxPeers(value: number | undefined): number {
  if (value === undefined) return CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE;
  if (!Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}

function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  if (ranges.length <= 1) return [...ranges];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      merged[merged.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, range.end),
      };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

function intersectRanges(target: readonly LineRange[], start: number, end: number): LineRange[] {
  const result: LineRange[] = [];
  for (const range of target) {
    if (range.end < start) continue;
    if (range.start > end) break;
    result.push({ start: Math.max(start, range.start), end: Math.min(end, range.end) });
  }
  return result;
}

function samePeers(a: readonly CloneBlock[], b: readonly CloneBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.path !== right.path || left.start !== right.start || left.end !== right.end) {
      return false;
    }
  }
  return true;
}

/**
 * Normalizes a snapshot's pairs by canonicalizing mirrored pairs, dropping
 * degenerate self-pairs, and grouping directed (subject -> peer) observations.
 */
function indexSubjectPeers(
  pairs: readonly ClonePair[],
): Map<string, Map<string, { peer: CloneBlock; spans: LineRange[] }>> {
  if (!Array.isArray(pairs)) return invalid();
  if (pairs.length > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');

  const uniquePairs = new Map<string, readonly [CloneBlock, CloneBlock]>();
  for (let i = 0; i < pairs.length; i++) {
    if (!Object.hasOwn(pairs, i)) return invalid();
    const pair = pairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return invalid();
    let first = normalizeBlock(pair.first);
    let second = normalizeBlock(pair.second);
    const order = compareBlock(first, second);
    if (order === 0) continue;
    if (order > 0) [first, second] = [second, first];
    const key = JSON.stringify([
      first.path,
      first.start,
      first.end,
      second.path,
      second.start,
      second.end,
    ]);
    if (!uniquePairs.has(key)) uniquePairs.set(key, [first, second]);
  }

  const bySubjectPath = new Map<string, Map<string, { peer: CloneBlock; spans: LineRange[] }>>();
  const record = (subject: CloneBlock, peer: CloneBlock): void => {
    let peerMap = bySubjectPath.get(subject.path);
    if (!peerMap) {
      peerMap = new Map();
      bySubjectPath.set(subject.path, peerMap);
    }
    const key = blockKey(peer);
    let entry = peerMap.get(key);
    if (!entry) {
      entry = { peer, spans: [] };
      peerMap.set(key, entry);
    }
    entry.spans.push({ start: subject.start, end: subject.end });
  };

  for (const [first, second] of uniquePairs.values()) {
    record(first, second);
    record(second, first);
  }
  return bySubjectPath;
}

function collapseOverlappingPeers(peers: readonly CloneBlock[]): CloneBlock[] {
  if (peers.length <= 1) return [...peers];
  const sorted = [...peers].sort(compareBlock);
  const collapsed: CloneBlock[] = [];
  for (const peer of sorted) {
    const previous = collapsed.at(-1);
    if (previous && previous.path === peer.path && peer.start <= previous.end) {
      collapsed[collapsed.length - 1] = {
        path: previous.path,
        start: previous.start,
        end: Math.max(previous.end, peer.end),
      };
    } else {
      collapsed.push(peer);
    }
  }
  return collapsed;
}

/**
 * Computes compact, sorted, non-overlapping equal-depth ranges over `targetRanges`
 * using sweep-line interval operations without expanding lines.
 */
function sweepDepthRanges(
  peerMap: Map<string, { peer: CloneBlock; spans: LineRange[] }> | undefined,
  targetRanges: readonly LineRange[],
  maxPeersPerRange: number,
  includeZero: boolean,
): SweepSegment[] {
  if (targetRanges.length === 0) return [];
  const boundaries = new Set<number>();
  const eventsByLine = new Map<number, Array<{ readonly key: string; readonly delta: 1 | -1 }>>();
  const peerByKey = new Map<string, CloneBlock>();

  const pushEvent = (line: number, key: string, delta: 1 | -1): void => {
    boundaries.add(line);
    let list = eventsByLine.get(line);
    if (!list) {
      list = [];
      eventsByLine.set(line, list);
    }
    list.push({ key, delta });
  };

  if (includeZero) {
    for (const range of targetRanges) {
      boundaries.add(range.start);
      boundaries.add(range.end + 1);
    }
  }

  if (peerMap) {
    for (const [key, entry] of peerMap) {
      const clipped: LineRange[] = [];
      for (const span of entry.spans) {
        clipped.push(...intersectRanges(targetRanges, span.start, span.end));
      }
      const merged = mergeRanges(clipped);
      if (merged.length === 0) continue;
      peerByKey.set(key, entry.peer);
      for (const range of merged) {
        pushEvent(range.start, key, 1);
        pushEvent(range.end + 1, key, -1);
      }
    }
  }

  const sortedBoundaries = [...boundaries].sort((a, b) => a - b);
  const active = new Set<string>();
  const segments: SweepSegment[] = [];

  for (let i = 0; i < sortedBoundaries.length - 1; i++) {
    const line = sortedBoundaries[i]!;
    const nextLine = sortedBoundaries[i + 1]!;
    const events = eventsByLine.get(line);
    if (events) {
      for (const event of events) {
        if (event.delta === 1) active.add(event.key);
        else active.delete(event.key);
      }
    }
    const start = line;
    const end = nextLine - 1;
    if (end < start) continue;

    // Only emit intervals inside targetRanges (gaps between disjoint target ranges are skipped).
    const withinTarget = intersectRanges(targetRanges, start, end);
    if (withinTarget.length === 0) continue;

    const collapsedPeers =
      active.size === 0
        ? []
        : collapseOverlappingPeers([...active].map((key) => peerByKey.get(key)!));
    const depth = collapsedPeers.length;
    if (depth === 0 && !includeZero) continue;

    const peers = collapsedPeers.slice(0, maxPeersPerRange);
    const omittedPeerCount = depth - peers.length;

    for (const piece of withinTarget) {
      const previous = segments.at(-1);
      if (
        previous &&
        previous.end + 1 === piece.start &&
        previous.depth === depth &&
        previous.omittedPeerCount === omittedPeerCount &&
        samePeers(previous.peers, peers)
      ) {
        segments[segments.length - 1] = {
          start: previous.start,
          end: piece.end,
          depth,
          peers,
          omittedPeerCount,
        };
      } else {
        segments.push({
          start: piece.start,
          end: piece.end,
          depth,
          peers,
          omittedPeerCount,
        });
      }
    }
  }

  return segments;
}

function normalizeCorrespondences(
  values: readonly CloneLineCorrespondence[],
): CloneLineCorrespondence[] {
  if (!Array.isArray(values)) return invalid();
  if (values.length > CLONE_CHANGED_LINE_DEPTH_MAX_CORRESPONDENCES) {
    throw new NormalizationError('size_limit');
  }
  const result: CloneLineCorrespondence[] = [];
  for (let i = 0; i < values.length; i++) {
    if (!Object.hasOwn(values, i)) return invalid();
    const row = values[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid();
    const { basePath, baseStart, headPath, headStart, lineCount } = row;
    if (
      typeof basePath !== 'string' ||
      typeof headPath !== 'string' ||
      !Number.isSafeInteger(baseStart) ||
      !Number.isSafeInteger(headStart) ||
      !Number.isSafeInteger(lineCount) ||
      baseStart < 1 ||
      headStart < 1 ||
      lineCount < 1 ||
      baseStart + lineCount - 1 >= Number.MAX_SAFE_INTEGER ||
      headStart + lineCount - 1 >= Number.MAX_SAFE_INTEGER
    ) {
      return invalid();
    }
    result.push({
      basePath: repositoryRelativePath(basePath, 'invalid_input'),
      baseStart,
      headPath: repositoryRelativePath(headPath, 'invalid_input'),
      headStart,
      lineCount,
    });
  }
  return result;
}

/**
 * Measures how many distinct peer blocks each changed line participates with in a
 * complete normalized jscpd snapshot. Emits compact equal-depth ranges with bounded
 * peer locations using sweep-line interval operations.
 */
export function measureCloneChangedLineDepth(
  input: CloneChangedLineDepthInput,
): CloneChangedLineDepthResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const maxPeersPerRange = normalizeMaxPeers(input.maxPeersPerRange);
  if (!input.snapshot || !input.changedFiles || input.snapshot.coverage === 'unavailable') {
    return {
      status: 'incomplete',
      reason: 'unavailable_scan',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange,
      files: [],
    };
  }
  if (input.snapshot.coverage !== 'complete') return invalid();

  const settings = normalizeSettings(input.snapshot.settings).value;
  const changed = indexChangedLines(input.changedFiles);
  const bySubject = indexSubjectPeers(input.snapshot.pairs);

  const files: CloneChangedLineDepthFile[] = [];
  for (const path of [...changed.keys()].sort(compareText)) {
    const targetRanges = changed.get(path)!;
    const ranges = sweepDepthRanges(bySubject.get(path), targetRanges, maxPeersPerRange, false);
    if (ranges.length > 0) {
      files.push({ path, ranges });
    }
  }

  return {
    status: 'complete',
    evidenceCeiling: 'static_tool',
    settings,
    maxPeersPerRange,
    files,
  };
}

/**
 * Compares clone peer depth between two complete jscpd snapshots exclusively across
 * explicitly corresponding head/base lines under identical detector settings.
 */
export function compareCloneChangedLineDepth(
  input: CloneChangedLineDepthComparisonInput,
): CloneChangedLineDepthComparisonResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const maxPeersPerRange = normalizeMaxPeers(input.maxPeersPerRange);
  const correspondences = normalizeCorrespondences(input.correspondences);

  if (
    !input.base ||
    !input.head ||
    !input.changedFiles ||
    input.base.coverage === 'unavailable' ||
    input.head.coverage === 'unavailable'
  ) {
    return {
      status: 'incomparable',
      reason: 'unavailable_scan',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange,
      changes: [],
    };
  }
  if (input.base.coverage !== 'complete' || input.head.coverage !== 'complete') return invalid();

  const baseSettings = normalizeSettings(input.base.settings);
  const headSettings = normalizeSettings(input.head.settings);
  if (baseSettings.key !== headSettings.key) {
    return {
      status: 'incomparable',
      reason: 'detector_settings_mismatch',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange,
      changes: [],
    };
  }

  const changed = indexChangedLines(input.changedFiles);
  const baseBySubject = indexSubjectPeers(input.base.pairs);
  const headBySubject = indexSubjectPeers(input.head.pairs);

  const changes: CloneChangedLineDepthDeltaRange[] = [];

  for (const corr of correspondences) {
    const headChanged = changed.get(corr.headPath);
    if (!headChanged) continue;
    const headEnd = corr.headStart + corr.lineCount - 1;
    const overlappedHead = intersectRanges(headChanged, corr.headStart, headEnd);
    if (overlappedHead.length === 0) continue;

    const offset = corr.headStart - corr.baseStart;

    for (const headRange of overlappedHead) {
      const baseRange: LineRange = {
        start: headRange.start - offset,
        end: headRange.end - offset,
      };
      const baseSegments = sweepDepthRanges(baseBySubject.get(corr.basePath), [baseRange], 0, true);
      const headSegments = sweepDepthRanges(
        headBySubject.get(corr.headPath),
        [headRange],
        maxPeersPerRange,
        true,
      );

      let bi = 0;
      let hi = 0;
      while (bi < baseSegments.length && hi < headSegments.length) {
        const bSeg = baseSegments[bi]!;
        const hSeg = headSegments[hi]!;
        const bStartHead = bSeg.start + offset;
        const bEndHead = bSeg.end + offset;
        const start = Math.max(bStartHead, hSeg.start);
        const end = Math.min(bEndHead, hSeg.end);
        if (start <= end && bSeg.depth !== hSeg.depth) {
          changes.push({
            headPath: corr.headPath,
            headStart: start,
            headEnd: end,
            basePath: corr.basePath,
            baseStart: start - offset,
            baseEnd: end - offset,
            baseDepth: bSeg.depth,
            headDepth: hSeg.depth,
            delta: hSeg.depth - bSeg.depth,
            headPeers: hSeg.peers,
            headOmittedPeerCount: hSeg.omittedPeerCount,
          });
        }
        if (bEndHead < hSeg.end) bi++;
        else if (hSeg.end < bEndHead) hi++;
        else {
          bi++;
          hi++;
        }
      }
    }
  }

  changes.sort(
    (a, b) =>
      compareText(a.headPath, b.headPath) ||
      a.headStart - b.headStart ||
      a.headEnd - b.headEnd ||
      compareText(a.basePath, b.basePath) ||
      a.baseStart - b.baseStart ||
      a.baseEnd - b.baseEnd,
  );

  return {
    status: 'comparable',
    evidenceCeiling: 'static_tool',
    settings: headSettings.value,
    maxPeersPerRange,
    changes,
  };
}
