import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
} from './changed-lines.js';
import type { CloneBlock, ClonePair } from './clone-block-evidence.js';
import { NormalizationError } from './sarif.js';

export interface CloneOccurrenceMapping {
  readonly base: CloneBlock;
  readonly head: CloneBlock;
}

export interface CompleteChangedLineObservations {
  readonly complete: boolean;
  readonly files: readonly ChangedFile[];
}

export interface ClonePairDivergenceInput {
  readonly basePairs: readonly ClonePair[];
  readonly mappings: readonly CloneOccurrenceMapping[];
  readonly changedLines: CompleteChangedLineObservations;
}

export interface ClonePairDivergence {
  readonly baseFirst: CloneBlock;
  readonly baseSecond: CloneBlock;
  readonly headFirst: CloneBlock & { readonly edited: boolean };
  readonly headSecond: CloneBlock & { readonly edited: boolean };
}

export type ClonePairDivergenceResult =
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly divergences: readonly ClonePairDivergence[];
    }
  | {
      readonly complete: false;
      readonly reason: 'incomplete_mappings' | 'incomplete_changed_lines' | 'ambiguous_mapping';
      readonly evidenceCeiling: 'static_tool';
      readonly divergences: readonly [];
    };

const MAX_PAIRS = 2000;
const MAX_MAPPINGS = 10000;

type Key = string;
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
function key(block: CloneBlock): Key {
  return JSON.stringify([block.path, block.start, block.end]);
}
function compare(a: CloneBlock, b: CloneBlock): number {
  return (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start || a.end - b.end;
}
function overlap(index: ChangedLineIndex, block: CloneBlock): boolean {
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
function incomplete(
  reason: 'incomplete_mappings' | 'incomplete_changed_lines' | 'ambiguous_mapping',
): ClonePairDivergenceResult {
  return { complete: false, reason, evidenceCeiling: 'static_tool', divergences: [] };
}

/** Reports asymmetric edits for mapped occurrences of previously observed clone pairs. */
export function compareClonePairDivergence(
  input: ClonePairDivergenceInput,
): ClonePairDivergenceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  if (
    !Array.isArray(input.basePairs) ||
    input.basePairs.length > MAX_PAIRS ||
    !Array.isArray(input.mappings) ||
    input.mappings.length > MAX_MAPPINGS
  )
    throw new NormalizationError(
      input.basePairs?.length > MAX_PAIRS ? 'size_limit' : 'invalid_input',
    );
  const observations = input.changedLines;
  if (
    !observations ||
    typeof observations !== 'object' ||
    Array.isArray(observations) ||
    typeof observations.complete !== 'boolean'
  )
    return invalid();
  const changed = indexChangedLines(observations.files);

  const pairs: Array<readonly [CloneBlock, CloneBlock]> = [];
  const needed = new Map<Key, CloneBlock>();
  const pairKeys = new Set<string>();
  for (let i = 0; i < input.basePairs.length; i++) {
    if (!Object.hasOwn(input.basePairs, i)) return invalid();
    const pair = input.basePairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return invalid();
    let first = normalizeBlock(pair.first);
    let second = normalizeBlock(pair.second);
    if (key(first) === key(second)) return invalid();
    if (compare(first, second) > 0) [first, second] = [second, first];
    needed.set(key(first), first);
    needed.set(key(second), second);
    const pairKey = JSON.stringify([key(first), key(second)]);
    if (!pairKeys.has(pairKey)) {
      pairs.push([first, second]);
      pairKeys.add(pairKey);
    }
  }

  const mapped = new Map<Key, CloneBlock>();
  const targets = new Map<Key, CloneBlock>();
  for (let i = 0; i < input.mappings.length; i++) {
    if (!Object.hasOwn(input.mappings, i)) return invalid();
    const entry = input.mappings[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid();
    const base = normalizeBlock(entry.base);
    const head = normalizeBlock(entry.head);
    const baseKey = key(base);
    const headKey = key(head);
    if (!needed.has(baseKey)) return incomplete('ambiguous_mapping');
    if (mapped.has(baseKey) || targets.has(headKey)) return incomplete('ambiguous_mapping');
    mapped.set(baseKey, head);
    targets.set(headKey, head);
  }
  if ([...needed.keys()].some((id) => !mapped.has(id))) return incomplete('incomplete_mappings');
  const headBlocks = [...targets.values()].sort(compare);
  for (let i = 1; i < headBlocks.length; i++) {
    const previous = headBlocks[i - 1]!;
    const current = headBlocks[i]!;
    if (previous.path === current.path && current.start <= previous.end)
      return incomplete('ambiguous_mapping');
  }
  if (!observations.complete) return incomplete('incomplete_changed_lines');

  const divergences: ClonePairDivergence[] = [];
  for (const [baseFirst, baseSecond] of pairs) {
    const headFirst = mapped.get(key(baseFirst))!;
    const headSecond = mapped.get(key(baseSecond))!;
    const firstEdited = overlap(changed, headFirst);
    const secondEdited = overlap(changed, headSecond);
    if (firstEdited !== secondEdited)
      divergences.push({
        baseFirst,
        baseSecond,
        headFirst: { ...headFirst, edited: firstEdited },
        headSecond: { ...headSecond, edited: secondEdited },
      });
  }
  divergences.sort(
    (a, b) => compare(a.baseFirst, b.baseFirst) || compare(a.baseSecond, b.baseSecond),
  );
  return { complete: true, evidenceCeiling: 'static_tool', divergences };
}
