import { describe, expect, it } from 'vitest';
import { normalizeSarif } from '../src/sarif.js';
import {
  reconcileCheckAnnotations,
  ingestCheckAnnotations,
  type CheckAnnotationSnapshot,
} from '../src/check-annotation-ingestion.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const provenance = {
  appId: 3,
  checkRunId: 4,
  toolName: 'checker',
  toolVersion: '1',
  tier: 1 as const,
};
const annotation = {
  path: 'src/a.ts',
  start_line: 5,
  end_line: 5,
  message: 'diagnostic',
  annotation_level: 'warning',
};
const upload = normalizeSarif(
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'checker', version: '1' } },
          results: [
            {
              ruleId: 'actual-rule',
              level: 'warning',
              message: { text: 'diagnostic' },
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
  provenance,
);
const snapshot = (): CheckAnnotationSnapshot => ({
  scope,
  complete: true,
  runs: [{ ...scope, provenance, annotations: [annotation] }],
  uploads: [],
});

describe('check annotation reconciliation', () => {
  it('counts attributed annotations only in a complete upload-free snapshot', () => {
    const [result] = reconcileCheckAnnotations(snapshot());
    expect(result).toMatchObject({
      checkRun: { appId: 3, checkRunId: 4 },
      countable: [0],
      unresolved: [],
    });
    expect(result!.evidence.tool).toEqual({ name: 'checker', version: '1' });
  });
  it('holds an uploaded SARIF text match when rule identity is unknown', () => {
    const [result] = reconcileCheckAnnotations({
      ...snapshot(),
      uploads: [{ ...scope, evidence: upload }],
    });
    expect(result).toMatchObject({ countable: [], unresolved: [0] });
  });
  it('holds unmatched diagnostics when upload overlap is unknown', () => {
    const value = snapshot();
    const [result] = reconcileCheckAnnotations({
      ...value,
      uploads: [{ ...scope, evidence: upload }],
      runs: [
        { ...value.runs[0]!, annotations: [{ ...annotation, message: 'different rendering' }] },
      ],
    });
    expect(result).toMatchObject({ countable: [], unresolved: [0] });
  });
  it('counts unmatched annotations when the trusted upload source establishes non-overlap', () => {
    const value = snapshot();
    const [result] = reconcileCheckAnnotations({
      ...value,
      uploads: [{ ...scope, evidence: upload, unrelatedCheckRuns: [{ appId: 3, checkRunId: 4 }] }],
      runs: [
        { ...value.runs[0]!, annotations: [{ ...annotation, message: 'unrelated diagnostic' }] },
      ],
    });
    expect(result).toMatchObject({ countable: [0], unresolved: [] });
  });
  it('holds indistinguishable check diagnostics and rejects repeated run identities', () => {
    const value = snapshot();
    const second = { ...value.runs[0]!, provenance: { ...provenance, checkRunId: 5 } };
    const results = reconcileCheckAnnotations({ ...value, runs: [value.runs[0]!, second] });
    expect(results.map((r) => [r.countable, r.unresolved])).toEqual([
      [[], [0]],
      [[], [0]],
    ]);
    expect(() =>
      reconcileCheckAnnotations({ ...value, runs: [value.runs[0]!, value.runs[0]!] }),
    ).toThrow();
  });
  it('rejects incomplete and cross-scope views, and excessive batches', () => {
    const value = snapshot();
    expect(() => reconcileCheckAnnotations({ ...value, complete: false })).toThrow();
    expect(() =>
      reconcileCheckAnnotations({
        ...value,
        uploads: [{ ...scope, headSha: 'b'.repeat(40), evidence: upload }],
      }),
    ).toThrow();
    expect(() =>
      reconcileCheckAnnotations({ ...value, runs: [{ ...value.runs[0]!, repositoryId: 99 }] }),
    ).toThrow();
    expect(() =>
      reconcileCheckAnnotations({ ...value, runs: Array(101).fill(value.runs[0]) }),
    ).toThrow();
  });
  it('does not let an ambiguous occurrence hide an eligible occurrence in either order', () => {
    const value = snapshot();
    const a = value.runs[0]!;
    const b = { ...a, provenance: { ...provenance, checkRunId: 5 } };
    for (const runs of [
      [a, b],
      [b, a],
    ]) {
      const result = reconcileCheckAnnotations({
        ...value,
        runs,
        uploads: [
          { ...scope, evidence: upload, unrelatedCheckRuns: [{ appId: 3, checkRunId: 5 }] },
        ],
      });
      expect(result.find((item) => item.checkRun.checkRunId === 4)).toMatchObject({
        unresolved: [0],
        countable: [],
      });
      expect(result.find((item) => item.checkRun.checkRunId === 5)).toMatchObject({
        countable: [0],
        unresolved: [],
      });
    }
  });
  it('counts same text from a verified unrelated upload rather than discarding it', () => {
    const [result] = reconcileCheckAnnotations({
      ...snapshot(),
      uploads: [{ ...scope, evidence: upload, unrelatedCheckRuns: [{ appId: 3, checkRunId: 4 }] }],
    });
    expect(result).toMatchObject({ countable: [0], unresolved: [] });
  });
  it('does not discard identical text from distinct annotation titles or app sources', () => {
    const value = snapshot();
    const first = { ...value.runs[0]!, annotations: [{ ...annotation, title: 'rule one' }] };
    const second = {
      ...value.runs[0]!,
      provenance: { ...provenance, appId: 7, checkRunId: 8 },
      annotations: [{ ...annotation, title: 'rule two' }],
    };
    const result = reconcileCheckAnnotations({ ...value, runs: [first, second] });
    expect(result.map((item) => [item.countable, item.unresolved])).toEqual([
      [[], [0]],
      [[], [0]],
    ]);
  });
  it('holds same-source indistinguishable annotations rather than assuming their rule identity', () => {
    const value = snapshot();
    const [result] = reconcileCheckAnnotations({
      ...value,
      runs: [{ ...value.runs[0]!, annotations: [annotation, annotation] }],
    });
    expect(result).toMatchObject({ countable: [], unresolved: [0, 1] });
  });
  it('composes scoped reads, trusted provenance and normalization', async () => {
    const calls: unknown[] = [];
    const result = await ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds: [4],
      uploads: [],
      reader: {
        async readAnnotations(id, sha) {
          calls.push([id, sha]);
          return { ...scope, appId: 3, checkRunId: id, annotations: [annotation] };
        },
      },
      toolProvenance: (appId, id) => {
        expect([appId, id]).toEqual([3, 4]);
        return provenance;
      },
    });
    expect(calls).toEqual([[4, scope.headSha]]);
    expect(result[0]).toMatchObject({
      checkRun: { appId: 3, checkRunId: 4 },
      countable: [0],
      evidence: { results: [{ message: 'diagnostic' }] },
    });
    await expect(
      ingestCheckAnnotations({
        scope,
        complete: true,
        checkRunIds: [4],
        uploads: [],
        reader: {
          async readAnnotations() {
            return { ...scope, repositoryId: 99, appId: 3, checkRunId: 4, annotations: [] };
          },
        },
        toolProvenance: () => provenance,
      }),
    ).rejects.toThrow();
  });
});
