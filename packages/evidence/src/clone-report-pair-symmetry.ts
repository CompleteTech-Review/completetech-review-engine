import type { ChangedFile } from './changed-lines.js';
import { summarizeCloneChangedLineCoverage } from './clone-changed-line-coverage.js';
import {
  correlateCloneBlocks,
  type ClonePair,
  type CloneBlockDiagnostic,
} from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import type { TrustedToolProvenance } from './sarif.js';

export interface CloneReportPairSymmetry {
  readonly status: 'complete';
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
  readonly uniquePairCount: number;
  readonly rawMultiplicity: number;
  readonly pairs: readonly (CloneBlockDiagnostic & { readonly rawMultiplicity: number })[];
  readonly files: readonly {
    readonly path: string;
    readonly uniquePairCount: number;
    readonly rawMultiplicity: number;
    readonly changedLines: number;
  }[];
  readonly totalChangedLines: number;
}

function pairKey(pair: ClonePair): string {
  return JSON.stringify([
    pair.first.path,
    pair.first.start,
    pair.first.end,
    pair.second.path,
    pair.second.start,
    pair.second.end,
  ]);
}

/** Summarizes bounded clone observations after folding mirrored unordered pairs. */
export function summarizeCloneReportPairSymmetry(
  observations: readonly ClonePair[],
  changedFiles: readonly ChangedFile[],
  provenance: TrustedToolProvenance,
  origin: JsonEvidenceOrigin,
): CloneReportPairSymmetry {
  const correlated = correlateCloneBlocks(observations, changedFiles, provenance, origin);
  const multiplicities = new Map<string, number>();
  for (const observation of observations) {
    const ordered = [observation.first, observation.second].sort(
      (a, b) =>
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start || a.end - b.end,
    );
    const normalized = { first: ordered[0]!, second: ordered[1]! };
    multiplicities.set(pairKey(normalized), (multiplicities.get(pairKey(normalized)) ?? 0) + 1);
  }

  const pairs = correlated.diagnostics.map((diagnostic) => ({
    ...diagnostic,
    rawMultiplicity: multiplicities.get(pairKey(diagnostic)) ?? 0,
  }));
  const coverage = summarizeCloneChangedLineCoverage(correlated, changedFiles);
  const fileCounts = new Map<string, { uniquePairCount: number; rawMultiplicity: number }>();
  for (const pair of pairs) {
    for (const path of new Set([pair.first.path, pair.second.path])) {
      const counts = fileCounts.get(path) ?? { uniquePairCount: 0, rawMultiplicity: 0 };
      counts.uniquePairCount += 1;
      counts.rawMultiplicity += pair.rawMultiplicity;
      fileCounts.set(path, counts);
    }
  }
  const files = (coverage.files ?? []).map((file) => ({
    ...fileCounts.get(file.path),
    path: file.path,
    changedLines: file.changedLines,
  }));

  return {
    status: 'complete',
    source: correlated.source,
    evidenceLevel: correlated.evidenceLevel,
    uniquePairCount: pairs.length,
    rawMultiplicity: pairs.reduce((total, pair) => total + pair.rawMultiplicity, 0),
    pairs,
    files: files.map((file) => ({
      path: file.path,
      uniquePairCount: file.uniquePairCount ?? 0,
      rawMultiplicity: file.rawMultiplicity ?? 0,
      changedLines: file.changedLines,
    })),
    totalChangedLines: coverage.totalChangedLines ?? 0,
  };
}
