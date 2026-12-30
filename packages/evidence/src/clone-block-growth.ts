import { repositoryRelativePath } from './changed-lines.js';
import type { CloneBlock, ClonePair } from './clone-block-evidence.js';

/** Detector identity and settings must be pinned identically across both revisions. */
export interface CloneBlockGrowthSettings {
  readonly toolName: 'jscpd';
  readonly toolVersion: string;
  readonly settingsFingerprint: string;
}

export interface CloneBlockGrowthOccurrence {
  /** Caller-authenticated identity mapping for this retained pair across revisions. */
  readonly occurrenceId: string;
  readonly pair: ClonePair;
  /** Changed paths attributed to this head observation by the trusted caller. */
  readonly changedFiles: readonly string[];
}

export interface CloneBlockGrowthSnapshot {
  readonly settings: CloneBlockGrowthSettings;
  readonly coverage: 'complete' | 'unavailable';
  readonly occurrences: readonly CloneBlockGrowthOccurrence[];
}

export interface CloneBlockGrowthObservation {
  readonly occurrenceId: string;
  readonly status: 'growth' | 'shrinkage' | 'unchanged';
  readonly first: {
    readonly path: string;
    readonly baseLines: number;
    readonly headLines: number;
    readonly change: number;
  };
  readonly second: {
    readonly path: string;
    readonly baseLines: number;
    readonly headLines: number;
    readonly change: number;
  };
  readonly changedFiles: readonly string[];
}

export const CLONE_BLOCK_GROWTH_MAX_PAIRS = 2000;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function canonicalBlock(value: CloneBlock): CloneBlock {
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

function settingsKey(settings: CloneBlockGrowthSettings): string {
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    settings.toolName !== 'jscpd' ||
    typeof settings.toolVersion !== 'string' ||
    !settings.toolVersion ||
    typeof settings.settingsFingerprint !== 'string' ||
    !settings.settingsFingerprint
  )
    return invalid();
  return JSON.stringify([settings.toolName, settings.toolVersion, settings.settingsFingerprint]);
}

function normalizedOccurrences(snapshot: CloneBlockGrowthSnapshot): Map<
  string,
  {
    pair: ClonePair;
    changedFiles: string[];
  }
> {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return invalid();
  settingsKey(snapshot.settings);
  if (snapshot.coverage !== 'complete' && snapshot.coverage !== 'unavailable') return invalid();
  if (
    !Array.isArray(snapshot.occurrences) ||
    snapshot.occurrences.length > CLONE_BLOCK_GROWTH_MAX_PAIRS
  )
    throw new Error(
      snapshot.occurrences?.length > CLONE_BLOCK_GROWTH_MAX_PAIRS
        ? 'size limit'
        : 'invalid normalized input',
    );
  const result = new Map<string, { pair: ClonePair; changedFiles: string[] }>();
  for (let i = 0; i < snapshot.occurrences.length; i++) {
    if (!Object.hasOwn(snapshot.occurrences, i)) return invalid();
    const row = snapshot.occurrences[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid();
    const { occurrenceId, pair, changedFiles } = row;
    if (
      typeof occurrenceId !== 'string' ||
      !occurrenceId ||
      occurrenceId.length > 256 ||
      result.has(occurrenceId)
    )
      return invalid();
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return invalid();
    let first = canonicalBlock(pair.first);
    let second = canonicalBlock(pair.second);
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    if (first.end - first.start !== second.end - second.start) return invalid();
    if (!Array.isArray(changedFiles)) return invalid();
    const paths = new Set<string>();
    for (const path of changedFiles) {
      if (typeof path !== 'string') return invalid();
      paths.add(repositoryRelativePath(path, 'invalid_input'));
    }
    result.set(occurrenceId, { pair: { first, second }, changedFiles: [...paths].sort() });
  }
  return result;
}

/** Compares caller-mapped retained pairs; first appearances and removals are omitted. */
export function compareCloneBlockGrowth(input: {
  readonly base: CloneBlockGrowthSnapshot;
  readonly head: CloneBlockGrowthSnapshot;
}):
  | {
      readonly status: 'incomparable';
      readonly reason: 'missing-coverage' | 'detector-settings-mismatch';
      readonly observations: readonly [];
    }
  | {
      readonly status: 'comparable';
      readonly observations: readonly CloneBlockGrowthObservation[];
    } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const base = normalizedOccurrences(input.base);
  const head = normalizedOccurrences(input.head);
  if (input.base.coverage !== 'complete' || input.head.coverage !== 'complete')
    return { status: 'incomparable', reason: 'missing-coverage', observations: [] };
  if (settingsKey(input.base.settings) !== settingsKey(input.head.settings))
    return { status: 'incomparable', reason: 'detector-settings-mismatch', observations: [] };
  const observations: CloneBlockGrowthObservation[] = [];
  for (const [occurrenceId, current] of head) {
    const previous = base.get(occurrenceId);
    if (!previous) continue;
    const sides = ([0, 1] as const).map((index) => {
      const baseBlock = index === 0 ? previous.pair.first : previous.pair.second;
      const headBlock = index === 0 ? current.pair.first : current.pair.second;
      const baseLines = baseBlock.end - baseBlock.start + 1;
      const headLines = headBlock.end - headBlock.start + 1;
      return { path: headBlock.path, baseLines, headLines, change: headLines - baseLines };
    });
    const sum = sides[0]!.change + sides[1]!.change;
    observations.push({
      occurrenceId,
      status: sum > 0 ? 'growth' : sum < 0 ? 'shrinkage' : 'unchanged',
      first: sides[0]!,
      second: sides[1]!,
      changedFiles: current.changedFiles,
    });
  }
  observations.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
  return { status: 'comparable', observations };
}
