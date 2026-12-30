import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import type { correlateCloneBlocks } from './clone-block-evidence.js';

type CloneCorrelation = ReturnType<typeof correlateCloneBlocks>;

export interface CloneChangedLineCoverage {
  readonly status: 'complete' | 'incomplete';
  readonly source: CloneCorrelation['source'] | null;
  readonly evidenceLevel: CloneCorrelation['evidenceLevel'] | null;
  readonly tool: CloneCorrelation['tool'] | null;
  readonly files: readonly { readonly path: string; readonly changedLines: number }[] | null;
  readonly totalChangedLines: number | null;
}

function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) };
    } else merged.push(range);
  }
  return merged;
}

function intersections(changed: readonly LineRange[], start: number, end: number): LineRange[] {
  const result: LineRange[] = [];
  for (const range of changed) {
    if (range.end < start) continue;
    if (range.start > end) break;
    result.push({ start: Math.max(start, range.start), end: Math.min(end, range.end) });
  }
  return result;
}

/** Counts the union of changed lines covered by retained jscpd pair sides. */
export function summarizeCloneChangedLineCoverage(
  correlation: CloneCorrelation | undefined,
  changedFiles: readonly ChangedFile[] | undefined,
): CloneChangedLineCoverage {
  if (!correlation || !changedFiles) {
    return {
      status: 'incomplete',
      source: null,
      evidenceLevel: null,
      tool: null,
      files: null,
      totalChangedLines: null,
    };
  }

  const changed = indexChangedLines(changedFiles);
  const covered = new Map<string, LineRange[]>();
  for (const diagnostic of correlation.diagnostics) {
    for (const side of [diagnostic.first, diagnostic.second]) {
      if (!side.overlapsChangedLines) continue;
      const ranges = changed.get(side.path);
      if (!ranges) continue;
      const existing = covered.get(side.path) ?? [];
      existing.push(...intersections(ranges, side.start, side.end));
      covered.set(side.path, existing);
    }
  }

  const files = [...changed.keys()].sort().map((path) => ({
    path,
    changedLines: mergeRanges(covered.get(path) ?? []).reduce(
      (count, range) => count + range.end - range.start + 1,
      0,
    ),
  }));
  return {
    status: 'complete',
    source: correlation.source,
    evidenceLevel: correlation.evidenceLevel,
    tool: correlation.tool,
    files,
    totalChangedLines: files.reduce((total, file) => total + file.changedLines, 0),
  };
}
