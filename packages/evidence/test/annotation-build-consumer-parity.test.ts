import { describe, expect, it } from 'vitest';
import { projectFrontendBuildAnnotations } from '../src/frontend-build-annotations.js';
import {
  ingestCheckAnnotations,
  type AnnotationScope,
  type CheckAnnotationSnapshot,
} from '../src/check-annotation-ingestion.js';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';

const scope: AnnotationScope = {
  installationId: 1,
  repositoryId: 2,
  headSha: 'a'.repeat(40),
};

const diagnostics = {
  selectedApp: {
    path: 'src/selected.ts',
    start_line: 4,
    end_line: 4,
    message: 'selected app diagnostic',
    annotation_level: 'failure',
  },
  verifiedOtherApp: {
    path: 'src/other.ts',
    start_line: 8,
    end_line: 8,
    message: 'verified unrelated diagnostic',
    annotation_level: 'warning',
  },
  possibleOverlap: {
    path: 'src/overlap.ts',
    start_line: 12,
    end_line: 12,
    message: 'possible upload overlap',
    annotation_level: 'failure',
  },
  partialInventory: {
    path: 'src/partial.ts',
    start_line: 16,
    end_line: 16,
    message: 'only partly attested unrelated',
    annotation_level: 'notice',
  },
  unselected: {
    path: 'src/unselected.ts',
    start_line: 20,
    end_line: 20,
    message: 'unselected run diagnostic',
    annotation_level: 'failure',
  },
} as const;

const runs = [
  { appId: 11, checkRunId: 101, annotations: [diagnostics.selectedApp] },
  { appId: 22, checkRunId: 201, annotations: [diagnostics.verifiedOtherApp] },
  { appId: 22, checkRunId: 202, annotations: [diagnostics.possibleOverlap] },
  { appId: 11, checkRunId: 102, annotations: [diagnostics.partialInventory] },
  { appId: 22, checkRunId: 203, annotations: [diagnostics.unselected] },
] as const;

const runRef = ({ appId, checkRunId }: { appId: number; checkRunId: number }) => ({
  appId,
  checkRunId,
});

const upload = (
  message: string,
  unrelatedCheckRuns: readonly { appId: number; checkRunId: number }[],
) => ({
  ...scope,
  evidence: normalizeCheckAnnotations(
    [
      {
        path: 'src/upload.ts',
        start_line: 30,
        end_line: 30,
        message,
        annotation_level: 'warning',
      },
    ],
    {
      appId: 90,
      checkRunId: message === 'upload one' ? 901 : 902,
      toolName: 'ci',
      toolVersion: '1',
      tier: 1,
    },
  ).evidence,
  unrelatedCheckRuns,
});

const uploads = [
  upload('upload one', [
    { appId: 11, checkRunId: 101 },
    { appId: 22, checkRunId: 201 },
    { appId: 11, checkRunId: 102 },
  ]),
  upload('upload two', [
    { appId: 11, checkRunId: 101 },
    { appId: 22, checkRunId: 201 },
    { appId: 22, checkRunId: 203 },
  ]),
] as const;

const expectedDiagnostic = (
  appId: number,
  checkRunId: number,
  annotation: (typeof diagnostics)[keyof typeof diagnostics],
  severity: 'high' | 'medium' | 'low' | 'info',
) => ({
  appId,
  checkRunId,
  ruleId: 'check-run-annotation',
  message: annotation.message,
  severity,
  path: annotation.path,
  startLine: annotation.start_line,
  endLine: annotation.end_line,
  change: 'changed_line',
  evidenceLevel: 'static_tool',
});

describe('frontend build annotation consumer parity', () => {
  it('keeps ingestion and the selected frontend projection aligned across order and selection changes', async () => {
    const replayIngest = async (
      orderedRuns: readonly (typeof runs)[number][],
      orderedUploads: readonly (typeof uploads)[number][],
    ) =>
      ingestCheckAnnotations({
        scope,
        complete: true,
        checkRunIds: orderedRuns.map((run) => run.checkRunId),
        uploads: orderedUploads,
        reader: {
          async readAnnotations(checkRunId) {
            const run = orderedRuns.find((candidate) => candidate.checkRunId === checkRunId)!;
            return { ...scope, appId: run.appId, checkRunId, annotations: run.annotations };
          },
        },
        toolProvenance: (appId) => ({ toolName: `app-${appId}`, toolVersion: '1', tier: 0 }),
      });

    const snapshotFor = (
      orderedRuns: readonly (typeof runs)[number][],
      orderedUploads: readonly (typeof uploads)[number][],
    ): CheckAnnotationSnapshot => ({
      scope,
      complete: true,
      runs: orderedRuns.map((run) => ({
        ...scope,
        provenance: {
          appId: run.appId,
          checkRunId: run.checkRunId,
          toolName: `app-${run.appId}`,
          toolVersion: '1',
          tier: 0,
        },
        annotations: run.annotations,
      })),
      uploads: orderedUploads,
    });

    const selected = runs.slice(0, 4).map(runRef);
    const expectedAll = [
      expectedDiagnostic(11, 101, diagnostics.selectedApp, 'high'),
      expectedDiagnostic(22, 201, diagnostics.verifiedOtherApp, 'medium'),
    ];
    const expectedIngestion = [
      { appId: 11, checkRunId: 101, countable: [0], unresolved: [] },
      { appId: 22, checkRunId: 201, countable: [0], unresolved: [] },
      { appId: 22, checkRunId: 202, countable: [], unresolved: [0] },
      { appId: 11, checkRunId: 102, countable: [], unresolved: [0] },
      { appId: 22, checkRunId: 203, countable: [], unresolved: [0] },
    ];

    for (const [orderedRuns, orderedUploads] of [
      [runs, uploads],
      [[...runs].reverse(), [...uploads].reverse()],
    ] as const) {
      const ingested = await replayIngest(orderedRuns, orderedUploads);
      expect(
        ingested
          .map((entry) => ({
            ...entry.checkRun,
            countable: entry.countable,
            unresolved: entry.unresolved,
          }))
          .sort((a, b) => a.appId - b.appId || a.checkRunId - b.checkRunId),
      ).toEqual(
        expectedIngestion.slice().sort((a, b) => a.appId - b.appId || a.checkRunId - b.checkRunId),
      );

      const all = projectFrontendBuildAnnotations({
        snapshot: snapshotFor(orderedRuns, orderedUploads),
        selectedRuns: selected,
        changedFiles: Object.values(diagnostics).map(({ path, start_line }) => ({
          path,
          lines: [{ start: start_line, end: start_line }],
        })),
        coverage: 'complete',
      });
      expect(all.diagnostics).toEqual(expectedAll);
      expect(all.unresolvedCount).toBe(2);

      const subset = projectFrontendBuildAnnotations({
        snapshot: snapshotFor(orderedRuns, orderedUploads),
        selectedRuns: [runRef(runs[0]!), runRef(runs[2]!)],
        changedFiles: Object.values(diagnostics).map(({ path, start_line }) => ({
          path,
          lines: [{ start: start_line, end: start_line }],
        })),
        coverage: 'complete',
      });
      expect(subset.diagnostics).toEqual([expectedAll[0]]);
      expect(subset.unresolvedCount).toBe(1);
    }
  });
});
