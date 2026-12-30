import { describe, expect, it } from 'vitest';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';
import { projectFrontendBuildAnnotations } from '../src/frontend-build-annotations.js';
import type { CheckAnnotationSnapshot } from '../src/check-annotation-ingestion.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const provenance = (appId: number, checkRunId: number) => ({
  appId,
  checkRunId,
  toolName: 'tsc',
  toolVersion: '5.9',
  tier: 0 as const,
});
const annotation = (
  path: string,
  line: number,
  message: string,
  level = 'failure',
  endLine = line,
) => ({
  path,
  start_line: line,
  end_line: endLine,
  message,
  annotation_level: level,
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
const project = (value: CheckAnnotationSnapshot, selected = [{ appId: 11, checkRunId: 7 }]) =>
  projectFrontendBuildAnnotations({
    snapshot: value,
    selectedRuns: selected,
    changedFiles: [{ path: 'src/a.ts', lines: [{ start: 4, end: 4 }] }],
    coverage: 'complete',
  });

describe('frontend build annotation projection', () => {
  it('selects by trusted app and run identity and preserves location attribution', () => {
    const value = snapshot([
      run(11, 7, [annotation('src/a.ts', 4, 'Type error')]),
      run(22, 7, [annotation('src/a.ts', 4, 'Other app diagnostic')]),
    ]);
    const result = project(value);
    expect(result.diagnostics).toEqual([
      {
        appId: 11,
        checkRunId: 7,
        ruleId: 'check-run-annotation',
        message: 'Type error',
        severity: 'high',
        path: 'src/a.ts',
        startLine: 4,
        endLine: 4,
        change: 'changed_line',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.card).toContain('1 frontend build diagnostic');
    expect(result.summary).toContain('1 frontend build diagnostic');
  });

  it('attributes a multiline annotation to changed lines anywhere in its range', () => {
    const result = project(
      snapshot([run(11, 7, [annotation('src/a.ts', 2, 'Type error', 'failure', 6)])]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      startLine: 2,
      endLine: 6,
      change: 'changed_line',
    });
  });

  it('rejects mismatched heads and distinguishes missing or incomplete coverage', () => {
    expect(() => project(snapshot([{ ...run(11, 7, []), headSha: 'b'.repeat(40) }]))).toThrow();
    for (const [coverage, text] of [
      ['missing', 'No frontend build checks selected.'],
      ['incomplete', 'Frontend build coverage is incomplete.'],
    ] as const) {
      const result = projectFrontendBuildAnnotations({
        snapshot: snapshot([]),
        selectedRuns: [],
        changedFiles: [],
        coverage,
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.card).toBe(text);
      expect(result.summary).toBe(text);
    }
  });

  it('rejects selected runs when coverage is missing but allows them when incomplete', () => {
    const value = snapshot([run(11, 7, [annotation('src/a.ts', 4, 'Type error')])]);
    const selectedRuns = [{ appId: 11, checkRunId: 7 }];
    expect(() =>
      projectFrontendBuildAnnotations({
        snapshot: value,
        selectedRuns,
        changedFiles: [{ path: 'src/a.ts', lines: [{ start: 4, end: 4 }] }],
        coverage: 'missing',
      }),
    ).toThrow();
    const incomplete = projectFrontendBuildAnnotations({
      snapshot: value,
      selectedRuns,
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 4, end: 4 }] }],
      coverage: 'incomplete',
    });
    expect(incomplete.diagnostics.map(({ message, change }) => ({ message, change }))).toEqual([
      { message: 'Type error', change: 'changed_line' },
    ]);
    expect(incomplete.card).toBe('Frontend build coverage is incomplete.');
  });

  it('holds duplicate observations overlapping an upload unresolved', () => {
    const annotations = [annotation('src/a.ts', 4, 'same')];
    const value = snapshot(
      [run(11, 7, annotations), run(12, 8, annotations)],
      [
        {
          ...scope,
          evidence: normalizeCheckAnnotations(annotations, provenance(99, 9)).evidence,
        },
      ],
    );
    const result = project(value, [
      { appId: 11, checkRunId: 7 },
      { appId: 12, checkRunId: 8 },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolvedCount).toBe(2);
  });

  it('handles empty results and ignores unrelated annotations outside trusted selection', () => {
    expect(project(snapshot([run(11, 7, [])])).diagnostics).toEqual([]);
    const result = project(
      snapshot([
        run(11, 7, [annotation('src/a.ts', 4, 'selected')]),
        run(90, 3, [annotation('src/a.ts', 4, 'unrelated')]),
      ]),
    );
    expect(result.diagnostics.map(({ message }) => message)).toEqual(['selected']);
  });

  it('does not infer a finding from a failed build without an annotation', () => {
    const result = project(snapshot([run(11, 7, [])]));
    expect(result.diagnostics).toEqual([]);
    expect(result.card).toBe('Frontend build checks ran; no diagnostics were observed.');
  });
});
