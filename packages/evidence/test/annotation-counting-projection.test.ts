import { describe, expect, it } from 'vitest';
import { projectCheckAnnotationCounts } from '../src/annotation-counting-projection.js';
import type { CheckAnnotationSnapshot } from '../src/check-annotation-ingestion.js';
import { normalizeSarif } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const annotation = {
  path: 'src/a.ts',
  start_line: 5,
  end_line: 5,
  message: 'same diagnostic',
  annotation_level: 'warning',
};
const makeRun = (appId: number, checkRunId: number, rows = [annotation]) => ({
  ...scope,
  annotations: rows,
  provenance: { appId, checkRunId, toolName: `app-${appId}`, toolVersion: '1', tier: 1 as const },
});
const upload = normalizeSarif(
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'upload-tool', version: '1' } },
          results: [
            {
              ruleId: 'possibly-same-rule',
              level: 'warning',
              message: { text: 'same diagnostic' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/a.ts' },
                    region: { startLine: 5 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  ),
  { toolName: 'upload-tool', toolVersion: '1', tier: 1 },
);
const snapshot = (overrides: Partial<CheckAnnotationSnapshot> = {}): CheckAnnotationSnapshot => ({
  scope,
  complete: true,
  runs: [makeRun(3, 4)],
  uploads: [],
  ...overrides,
});

describe('check annotation counting projection', () => {
  it('projects clean normalized rows with source identity and original indexes', () => {
    const result = projectCheckAnnotationCounts(
      snapshot({ runs: [makeRun(3, 4, [annotation, { ...annotation, path: 'src/b.ts' }])] }),
    );
    expect(result).toMatchObject({ status: 'complete', count: 2, uncertain: [] });
    expect(
      result.counted.map(({ appId, checkRunId, resultIndex }) => [appId, checkRunId, resultIndex]),
    ).toEqual([
      [3, 4, 0],
      [3, 4, 1],
    ]);
    expect(result.counted[0]?.evidenceLevel).toBe('static_tool');
  });

  it('marks exact duplicates from multiple apps uncertain without inferring duplication', () => {
    const result = projectCheckAnnotationCounts(snapshot({ runs: [makeRun(3, 4), makeRun(7, 8)] }));
    expect(result.count).toBe(0);
    expect(
      result.uncertain.map(({ appId, checkRunId, resultIndex }) => [
        appId,
        checkRunId,
        resultIndex,
      ]),
    ).toEqual([
      [3, 4, 0],
      [7, 8, 0],
    ]);
  });

  it('counts an exact text match when the upload source explicitly attests the run is unrelated', () => {
    const result = projectCheckAnnotationCounts(
      snapshot({
        uploads: [
          {
            ...scope,
            evidence: upload,
            unrelatedCheckRuns: [{ appId: 3, checkRunId: 4 }],
          },
        ],
      }),
    );
    expect(result).toMatchObject({ count: 1, uncertain: [] });
  });

  it('holds a matching upload result when the annotation rule identity is unresolved', () => {
    const result = projectCheckAnnotationCounts(
      snapshot({ uploads: [{ ...scope, evidence: upload }] }),
    );
    expect(result).toMatchObject({
      count: 0,
      uncertain: [{ appId: 3, checkRunId: 4, resultIndex: 0 }],
    });
  });

  it('does not accumulate counts across repeated evaluation', () => {
    const value = snapshot({
      runs: [makeRun(3, 4, [annotation, { ...annotation, path: 'src/b.ts' }])],
    });
    const first = projectCheckAnnotationCounts(value);
    const second = projectCheckAnnotationCounts(value);
    expect(second.count).toBe(first.count);
    expect(second.counted).toEqual(first.counted);
  });

  it('rejects incomplete collection and mismatched scope instead of reporting clean', () => {
    expect(() => projectCheckAnnotationCounts(snapshot({ complete: false }))).toThrow();
    expect(() =>
      projectCheckAnnotationCounts(
        snapshot({ uploads: [{ ...scope, headSha: 'b'.repeat(40), evidence: upload }] }),
      ),
    ).toThrow();
  });
});
