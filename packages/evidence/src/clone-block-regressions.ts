import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
} from './changed-lines.js';
import { NormalizationError } from './sarif.js';

const MAX_PAIRS = 2000;
const MAX_ID_LENGTH = 256;

export interface CloneBlockIdentity {
  readonly id: string;
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

export interface CloneBlockIdentityPair {
  readonly first: CloneBlockIdentity;
  readonly second: CloneBlockIdentity;
}

export interface CloneBlockSnapshot {
  /** False means the caller did not collect every pair for this snapshot. */
  readonly complete: boolean;
  readonly pairs: readonly CloneBlockIdentityPair[];
}

export interface CloneBlockRegression {
  readonly first: CloneBlockIdentity & { readonly overlapsChangedLines: boolean };
  readonly second: CloneBlockIdentity & { readonly overlapsChangedLines: boolean };
}

export type CloneBlockRegressionResult =
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly regressions: readonly CloneBlockRegression[];
    }
  | {
      readonly complete: false;
      readonly reason: 'incomplete_snapshot' | 'ambiguous_block_identity';
      readonly evidenceCeiling: 'static_tool';
      readonly regressions: readonly [];
    };

interface NormalizedSnapshot {
  readonly pairs: Map<string, readonly [CloneBlockIdentity, CloneBlockIdentity]>;
  readonly ambiguous: boolean;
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
      )
        ambiguous.add(current.id);
      else if (!previous) blocks.set(current.id, current);
    }
    const [left, right] = first.id < second.id ? [first, second] : [second, first];
    const key = JSON.stringify([left.id, right.id]);
    if (!pairs.has(key)) pairs.set(key, [left, right]);
  }
  return { pairs, ambiguous: ambiguous.size > 0 };
}

function overlaps(index: ChangedLineIndex, block: CloneBlockIdentity): boolean {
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

/** Compares complete normalized snapshots by caller-supplied stable block identity. */
export function compareCloneBlockRegressions(input: {
  readonly base: CloneBlockSnapshot;
  readonly head: CloneBlockSnapshot;
  readonly changedFiles: readonly ChangedFile[];
}): CloneBlockRegressionResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const changed = indexChangedLines(input.changedFiles);
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (!input.base.complete || !input.head.complete)
    return {
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      regressions: [],
    };
  if (base.ambiguous || head.ambiguous)
    return {
      complete: false,
      reason: 'ambiguous_block_identity',
      evidenceCeiling: 'static_tool',
      regressions: [],
    };

  const regressions: CloneBlockRegression[] = [];
  for (const [key, [first, second]] of head.pairs) {
    if (base.pairs.has(key)) continue;
    const firstChanged = overlaps(changed, first);
    const secondChanged = overlaps(changed, second);
    if (firstChanged || secondChanged)
      regressions.push({
        first: { ...first, overlapsChangedLines: firstChanged },
        second: { ...second, overlapsChangedLines: secondChanged },
      });
  }
  regressions.sort((a, b) =>
    a.first.id < b.first.id
      ? -1
      : a.first.id > b.first.id
        ? 1
        : a.second.id < b.second.id
          ? -1
          : a.second.id > b.second.id
            ? 1
            : 0,
  );
  return { complete: true, evidenceCeiling: 'static_tool', regressions };
}
