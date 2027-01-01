import type { ChangedFile } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

/** Matches the association limit enforced by `buildTestpilotLineMap`. */
export const COVERAGE_ISLANDS_MAX_EDGES = 100_000;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface CoverageIsland {
  readonly files: readonly string[];
  readonly testIds: readonly string[];
  readonly coveredLines: number;
}

export interface CoverageIslandsSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly changedFiles: number;
  readonly linkedFiles: number;
  readonly unlinkedFiles: number;
  readonly testsWithHits: number;
  readonly islands: number;
}

export interface TestpilotCoverageIslands {
  readonly binding: LineMapBinding;
  readonly summary: CoverageIslandsSummary;
  readonly islands: readonly CoverageIsland[];
  readonly unlinkedFiles: readonly string[];
}

function addAdjacencyEdge(graph: Map<string, Set<string>>, from: string, to: string): boolean {
  let neighbors = graph.get(from);
  if (!neighbors) {
    neighbors = new Set<string>();
    graph.set(from, neighbors);
  }
  if (neighbors.has(to)) return false;
  neighbors.add(to);
  return true;
}

/**
 * Builds an internal bipartite graph from `buildTestpilotLineMap` linking a changed
 * file to a test only when that test records positive coverage hits on at least one
 * changed line in that file.
 *
 * Returns connected components ("islands") of file paths and test IDs with unique
 * covered changed-line counts (overlapping hits counted once per line), plus changed
 * files lacking any positive-coverage edge. Neither file pairs nor line ranges are
 * materialized.
 *
 * Output preserves the admitted binding and describes recorded associations only; it
 * never infers test execution, passing checks or permission to skip tests.
 */
export function buildTestpilotCoverageIslands(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  reports: readonly TestCoverageReport[],
): TestpilotCoverageIslands {
  const lineMap = buildTestpilotLineMap(binding, changedFiles, reports);
  const frozenBinding: LineMapBinding = Object.freeze({
    repository: lineMap.binding.repository,
    head: lineMap.binding.head,
  });

  const fileToTests = new Map<string, Set<string>>();
  const testToFiles = new Map<string, Set<string>>();
  const fileCoveredLines = new Map<string, number>();
  const unlinkedFiles: string[] = [];
  let edges = 0;

  for (const file of lineMap.files) {
    let uniqueCovered = 0;
    for (const range of file.covered) {
      uniqueCovered += range.end - range.start + 1;
      for (const testId of range.testIds) {
        if (addAdjacencyEdge(fileToTests, file.path, testId)) {
          edges++;
          if (edges > COVERAGE_ISLANDS_MAX_EDGES) throw new NormalizationError('size_limit');
          addAdjacencyEdge(testToFiles, testId, file.path);
        }
      }
    }

    if (fileToTests.has(file.path)) {
      fileCoveredLines.set(file.path, uniqueCovered);
    } else {
      unlinkedFiles.push(file.path);
    }
  }

  const visitedFiles = new Set<string>();
  const visitedTests = new Set<string>();
  const islands: CoverageIsland[] = [];

  for (const file of lineMap.files) {
    if (!fileToTests.has(file.path) || visitedFiles.has(file.path)) continue;

    const islandFiles: string[] = [];
    const islandTests: string[] = [];
    let islandCoveredLines = 0;

    const stack: { readonly kind: 'file' | 'test'; readonly id: string }[] = [
      { kind: 'file', id: file.path },
    ];
    visitedFiles.add(file.path);

    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.kind === 'file') {
        islandFiles.push(node.id);
        islandCoveredLines += fileCoveredLines.get(node.id) ?? 0;
        const linkedTests = fileToTests.get(node.id);
        if (!linkedTests) continue;
        for (const testId of linkedTests) {
          if (visitedTests.has(testId)) continue;
          visitedTests.add(testId);
          stack.push({ kind: 'test', id: testId });
        }
      } else {
        islandTests.push(node.id);
        const linkedFiles = testToFiles.get(node.id);
        if (!linkedFiles) continue;
        for (const filePath of linkedFiles) {
          if (visitedFiles.has(filePath)) continue;
          visitedFiles.add(filePath);
          stack.push({ kind: 'file', id: filePath });
        }
      }
    }

    islandFiles.sort(compare);
    islandTests.sort(compare);
    islands.push(
      Object.freeze({
        files: Object.freeze(islandFiles),
        testIds: Object.freeze(islandTests),
        coveredLines: islandCoveredLines,
      }),
    );
  }

  islands.sort((a, b) => compare(a.files[0]!, b.files[0]!));
  unlinkedFiles.sort(compare);

  return Object.freeze({
    binding: frozenBinding,
    summary: Object.freeze({
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      changedFiles: lineMap.files.length,
      linkedFiles: fileCoveredLines.size,
      unlinkedFiles: unlinkedFiles.length,
      testsWithHits: testToFiles.size,
      islands: islands.length,
    }),
    islands: Object.freeze(islands),
    unlinkedFiles: Object.freeze(unlinkedFiles),
  });
}
