import { NormalizationError } from './sarif.js';
import {
  buildTestpilotHunkAttribution,
  type TestpilotHunkFile,
} from './testpilot-hunk-attribution.js';
import type { LineMapBinding, TestCoverageReport } from './testpilot-line-map.js';

export const MAX_HUNK_GROUP_HUNKS = 100_000;
export const MAX_HUNK_GROUP_EDGES = 100_000;
export const MAX_HUNK_GROUP_TRAVERSAL_STEPS = 400_000;
export const MAX_HUNK_GROUP_TRANSITIVE_ASSOCIATIONS = 100_000;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface HunkLocation {
  readonly path: string;
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

const compareHunkLocation = (a: HunkLocation, b: HunkLocation): number =>
  compare(a.path, b.path) || a.start - b.start || a.end - b.end || compare(a.id, b.id);

export interface TestpilotUnsupportedHunk extends HunkLocation {
  readonly coveredLines: number;
  readonly changedLines: number;
}

export interface TestpilotHunkGroupMember extends TestpilotUnsupportedHunk {
  readonly directTestIds: readonly string[];
  readonly transitiveTestIds: readonly string[];
}

export interface TestpilotCrossFileHunkGroup {
  readonly id: string;
  readonly crossFile: boolean;
  readonly filePaths: readonly string[];
  readonly members: readonly TestpilotHunkGroupMember[];
  readonly testIds: readonly string[];
}

export interface TestpilotCrossFileHunkGroupsSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly totalHunks: number;
  readonly supportedHunks: number;
  readonly unsupportedHunks: number;
  readonly groups: number;
  readonly crossFileGroups: number;
  readonly singleFileGroups: number;
  readonly directEdges: number;
}

export interface TestpilotCrossFileHunkGroups {
  readonly binding: LineMapBinding;
  readonly summary: TestpilotCrossFileHunkGroupsSummary;
  readonly groups: readonly TestpilotCrossFileHunkGroup[];
  readonly unsupportedHunks: readonly TestpilotUnsupportedHunk[];
}

interface SupportedHunkNode extends TestpilotUnsupportedHunk {
  readonly directTestIds: readonly string[];
}

/**
 * Groups path-qualified changed hunks connected through shared directly covering tests.
 * Uses a bounded bipartite BFS over hunk nodes and test IDs without materializing hunk pairs.
 * Contextual only: does not infer test outcomes, recommend skipping tests, or raise evidence levels.
 */
export function buildTestpilotCrossFileHunkGroups(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotCrossFileHunkGroups {
  const attribution = buildTestpilotHunkAttribution(binding, changedFiles, reports);

  // Integer indices into supportedNodes keep path-qualified hunks distinct even when local IDs repeat.
  const supportedNodes: SupportedHunkNode[] = [];
  const unsupportedHunks: TestpilotUnsupportedHunk[] = [];
  const testToHunks = new Map<string, number[]>();
  let totalHunks = 0;
  let directEdges = 0;

  for (const file of attribution.files) {
    for (const hunk of file.hunks) {
      totalHunks++;
      if (totalHunks > MAX_HUNK_GROUP_HUNKS) throw new NormalizationError('size_limit');

      const base: TestpilotUnsupportedHunk = {
        path: file.path,
        id: hunk.id,
        start: hunk.start,
        end: hunk.end,
        coveredLines: hunk.coveredLines,
        changedLines: hunk.changedLines,
      };

      if (hunk.testIds.length === 0) {
        unsupportedHunks.push(base);
        continue;
      }

      const nodeIndex = supportedNodes.length;
      const directTestIds = [...hunk.testIds].sort(compare);
      supportedNodes.push({ ...base, directTestIds });

      for (const testId of directTestIds) {
        directEdges++;
        if (directEdges > MAX_HUNK_GROUP_EDGES) throw new NormalizationError('size_limit');
        let hunksForTest = testToHunks.get(testId);
        if (!hunksForTest) {
          hunksForTest = [];
          testToHunks.set(testId, hunksForTest);
        }
        hunksForTest.push(nodeIndex);
      }
    }
  }

  unsupportedHunks.sort(compareHunkLocation);

  const visitedHunks = new Uint8Array(supportedNodes.length);
  const visitedTests = new Set<string>();
  const rawGroups: {
    members: TestpilotHunkGroupMember[];
    filePaths: string[];
    testIds: string[];
    crossFile: boolean;
  }[] = [];

  let traversalSteps = 0;
  let transitiveAssociations = 0;
  let crossFileGroups = 0;
  let singleFileGroups = 0;

  for (let start = 0; start < supportedNodes.length; start++) {
    if (visitedHunks[start] === 1) continue;

    const hunkQueue: number[] = [start];
    const testQueue: string[] = [];
    let hunkHead = 0;
    let testHead = 0;
    visitedHunks[start] = 1;

    const componentHunkIndices: number[] = [];
    const componentTestIds: string[] = [];

    while (hunkHead < hunkQueue.length || testHead < testQueue.length) {
      traversalSteps++;
      if (traversalSteps > MAX_HUNK_GROUP_TRAVERSAL_STEPS)
        throw new NormalizationError('size_limit');

      if (hunkHead < hunkQueue.length) {
        const hunkIndex = hunkQueue[hunkHead++]!;
        componentHunkIndices.push(hunkIndex);
        const node = supportedNodes[hunkIndex]!;
        for (const testId of node.directTestIds) {
          traversalSteps++;
          if (traversalSteps > MAX_HUNK_GROUP_TRAVERSAL_STEPS)
            throw new NormalizationError('size_limit');
          if (!visitedTests.has(testId)) {
            visitedTests.add(testId);
            componentTestIds.push(testId);
            testQueue.push(testId);
          }
        }
      } else {
        const testId = testQueue[testHead++]!;
        const neighbors = testToHunks.get(testId);
        if (!neighbors) continue;
        for (const neighborIndex of neighbors) {
          traversalSteps++;
          if (traversalSteps > MAX_HUNK_GROUP_TRAVERSAL_STEPS)
            throw new NormalizationError('size_limit');
          if (visitedHunks[neighborIndex] === 0) {
            visitedHunks[neighborIndex] = 1;
            hunkQueue.push(neighborIndex);
          }
        }
      }
    }

    componentTestIds.sort(compare);
    const componentNodes = componentHunkIndices
      .map((index) => supportedNodes[index]!)
      .sort(compareHunkLocation);

    const filePathSet = new Set<string>();
    const members: TestpilotHunkGroupMember[] = [];
    for (const node of componentNodes) {
      filePathSet.add(node.path);
      const transitiveCount = componentTestIds.length - node.directTestIds.length;
      transitiveAssociations += transitiveCount;
      if (transitiveAssociations > MAX_HUNK_GROUP_TRANSITIVE_ASSOCIATIONS)
        throw new NormalizationError('size_limit');

      const directSet = new Set(node.directTestIds);
      const transitiveTestIds =
        transitiveCount === 0 ? [] : componentTestIds.filter((testId) => !directSet.has(testId));

      members.push({
        path: node.path,
        id: node.id,
        start: node.start,
        end: node.end,
        coveredLines: node.coveredLines,
        changedLines: node.changedLines,
        directTestIds: node.directTestIds,
        transitiveTestIds,
      });
    }

    const filePaths = [...filePathSet].sort(compare);
    const crossFile = filePaths.length > 1;
    if (crossFile) crossFileGroups++;
    else singleFileGroups++;

    rawGroups.push({
      members,
      filePaths,
      testIds: componentTestIds,
      crossFile,
    });
  }

  rawGroups.sort((a, b) => compareHunkLocation(a.members[0]!, b.members[0]!));

  const groups: TestpilotCrossFileHunkGroup[] = rawGroups.map((group, index) => ({
    id: `group-${index + 1}`,
    crossFile: group.crossFile,
    filePaths: group.filePaths,
    members: group.members,
    testIds: group.testIds,
  }));

  return {
    binding: attribution.binding,
    summary: {
      changedLines: attribution.summary.changedLines,
      coveredLines: attribution.summary.coveredLines,
      totalHunks,
      supportedHunks: supportedNodes.length,
      unsupportedHunks: unsupportedHunks.length,
      groups: groups.length,
      crossFileGroups,
      singleFileGroups,
      directEdges,
    },
    groups,
    unsupportedHunks,
  };
}
