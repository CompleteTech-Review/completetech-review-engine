import { describe, expect, it } from 'vitest';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';
import { projectFrontendBuildFindingLinks } from '../src/frontend-build-annotations.js';
import type { CheckAnnotationSnapshot } from '../src/check-annotation-ingestion.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const provenance = (appId: number, checkRunId: number) => ({
  appId,
  checkRunId,
  toolName: 'tsc',
  toolVersion: '5.9',
  tier: 0 as const,
});
const annotation = (path: string, line: number, message: string) => ({
  path,
  start_line: line,
  end_line: line,
  message,
  annotation_level: 'failure',
});
const run = (appId: number, checkRunId: number, annotations: unknown[]) => ({
  ...scope,
  provenance: provenance(appId, checkRunId),
  annotations,
});
const snapshot = (
  runs: ReturnType<typeof run>[],
  uploads: CheckAnnotationSnapshot['uploads'] = [],
) => ({ scope, complete: true, runs, uploads }) satisfies CheckAnnotationSnapshot;
const finding = (id: string, headSha = scope.headSha) => ({ id, headSha });
const association = (
  appId: number,
  checkRunId: number,
  resultIndex: number,
  findingId: string,
) => ({ appId, checkRunId, resultIndex, findingId });
const project = (
  value: CheckAnnotationSnapshot,
  selectedRuns: { appId: number; checkRunId: number }[],
  findings: { id: string; headSha: string }[],
  associations: ReturnType<typeof association>[],
  coverage: 'complete' | 'missing' | 'incomplete' = 'complete',
) =>
  projectFrontendBuildFindingLinks({
    snapshot: value,
    selectedRuns,
    findings,
    associations,
    coverage,
  });

describe('frontend build finding links', () => {
  it('keeps the original normalized result index when an unresolved predecessor is filtered', () => {
    const annotations = [
      annotation('src/a.ts', 1, 'uncertain'),
      annotation('src/a.ts', 2, 'linked'),
    ];
    const value = snapshot(
      [run(11, 7, annotations), run(12, 8, [annotations[0]])],
      [
        {
          ...scope,
          evidence: normalizeCheckAnnotations(annotations, provenance(99, 9)).evidence,
          unrelatedCheckRuns: [
            { appId: 11, checkRunId: 7 },
            { appId: 12, checkRunId: 8 },
          ],
        },
      ],
    );
    expect(
      project(
        value,
        [{ appId: 11, checkRunId: 7 }],
        [finding('f1')],
        [association(11, 7, 1, 'f1')],
      ),
    ).toEqual([
      {
        appId: 11,
        checkRunId: 7,
        resultIndex: 1,
        findingId: 'f1',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(() =>
      project(
        value,
        [{ appId: 11, checkRunId: 7 }],
        [finding('f1')],
        [association(11, 7, 0, 'f1')],
      ),
    ).toThrow();
  });

  it('distinguishes identical coordinates across runs by app, run, and result index', () => {
    const value = snapshot([
      run(11, 7, [annotation('src/a.ts', 2, 'same')]),
      run(12, 7, [annotation('src/a.ts', 2, 'different text')]),
    ]);
    expect(
      project(
        value,
        [
          { appId: 11, checkRunId: 7 },
          { appId: 12, checkRunId: 7 },
        ],
        [finding('f1'), finding('f2')],
        [association(11, 7, 0, 'f1'), association(12, 7, 0, 'f2')],
      ),
    ).toHaveLength(2);
  });

  it('rejects an unselected run and a result from an explicitly unrelated upload', () => {
    const annotations = [annotation('src/a.ts', 2, 'same')];
    const upload = {
      ...scope,
      evidence: normalizeCheckAnnotations(annotations, provenance(99, 9)).evidence,
      unrelatedCheckRuns: [{ appId: 12, checkRunId: 8 }],
    };
    const value = snapshot([run(11, 7, annotations), run(12, 8, annotations)], [upload]);
    expect(() =>
      project(
        value,
        [{ appId: 11, checkRunId: 7 }],
        [finding('f1')],
        [association(11, 7, 0, 'f1')],
      ),
    ).toThrow();
    expect(() =>
      project(
        value,
        [{ appId: 12, checkRunId: 8 }],
        [finding('f1')],
        [association(11, 7, 0, 'f1')],
      ),
    ).toThrow();
    expect(
      project(
        value,
        [{ appId: 12, checkRunId: 8 }],
        [finding('f1')],
        [association(12, 8, 0, 'f1')],
      ),
    ).toMatchObject([{ findingId: 'f1' }]);
  });

  it('allows a selected countable result when no uploads exist', () => {
    const value = snapshot([run(11, 7, [annotation('src/a.ts', 2, 'diagnostic')])]);
    expect(
      project(
        value,
        [{ appId: 11, checkRunId: 7 }],
        [finding('f1')],
        [association(11, 7, 0, 'f1')],
      ),
    ).toMatchObject([{ findingId: 'f1', evidenceLevel: 'static_tool' }]);
  });

  it('returns no links for missing coverage and rejects associations without selected runs', () => {
    const value = snapshot([]);
    expect(project(value, [], [], [], 'missing')).toEqual([]);
    expect(() =>
      project(value, [], [finding('f1')], [association(11, 7, 0, 'f1')], 'missing'),
    ).toThrow();
  });

  it('rejects stale finding heads and does not expose diagnostic messages', () => {
    const value = snapshot([run(11, 7, [annotation('src/a.ts', 2, 'private diagnostic')])]);
    expect(() =>
      project(
        value,
        [{ appId: 11, checkRunId: 7 }],
        [finding('f1', 'b'.repeat(40))],
        [association(11, 7, 0, 'f1')],
      ),
    ).toThrow();
    const links = project(
      value,
      [{ appId: 11, checkRunId: 7 }],
      [finding('f1')],
      [association(11, 7, 0, 'f1')],
    );
    expect(JSON.stringify(links)).not.toContain('private diagnostic');
    expect(links[0]?.evidenceLevel).toBe('static_tool');
  });
});
