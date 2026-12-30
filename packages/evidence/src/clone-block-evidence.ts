import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
} from './changed-lines.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';

/** Inclusive head-side coordinates from a caller-normalized jscpd pair. */
export interface CloneBlock {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}
export interface ClonePair {
  readonly first: CloneBlock;
  readonly second: CloneBlock;
}
export interface MatchedCloneBlock extends CloneBlock {
  readonly overlapsChangedLines: boolean;
}
export interface CloneBlockDiagnostic {
  readonly code: 'duplicate-block';
  readonly first: MatchedCloneBlock;
  readonly second: MatchedCloneBlock;
}
export const CLONE_BLOCK_MAX_PAIRS = 2000;

function block(value: CloneBlock): CloneBlock {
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

function compare(a: CloneBlock, b: CloneBlock): number {
  return (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start || a.end - b.end;
}

function overlaps(index: ChangedLineIndex, value: CloneBlock): boolean {
  const ranges = index.get(value.path) ?? [];
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle]!.end < value.start) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length && ranges[low]!.start <= value.end;
}

/** Correlates normalized pairs; provenance and origin must come from a trusted caller. */
export function correlateCloneBlocks(
  pairs: readonly ClonePair[],
  changedFiles: readonly ChangedFile[],
  provenance: TrustedToolProvenance,
  origin: JsonEvidenceOrigin,
): {
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly CloneBlockDiagnostic[];
} {
  if (!Array.isArray(pairs)) throw new NormalizationError('invalid_input');
  const count = pairs.length;
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin))
    throw new NormalizationError('invalid_input');
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  const tool = { name: provenance.toolName, version: provenance.toolVersion, tier: 0 as const };
  const index = indexChangedLines(changedFiles);
  const unique = new Map<string, CloneBlockDiagnostic>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(pairs, i)) throw new NormalizationError('invalid_input');
    const pair = pairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair))
      throw new NormalizationError('invalid_input');
    let first = block(pair.first);
    let second = block(pair.second);
    if (compare(first, second) > 0) [first, second] = [second, first];
    const firstChanged = overlaps(index, first);
    const secondChanged = overlaps(index, second);
    if (!firstChanged && !secondChanged) continue;
    const key = JSON.stringify([
      first.path,
      first.start,
      first.end,
      second.path,
      second.start,
      second.end,
    ]);
    unique.set(key, {
      code: 'duplicate-block',
      first: { ...first, overlapsChangedLines: firstChanged },
      second: { ...second, overlapsChangedLines: secondChanged },
    });
  }
  const diagnostics = [...unique.values()].sort(
    (a, b) => compare(a.first, b.first) || compare(a.second, b.second),
  );
  return {
    source: origin === 'executed' ? 'static_tool' : 'model',
    evidenceLevel: origin === 'executed' ? 'static_tool' : 'model_inferred',
    tool,
    diagnostics,
  };
}
