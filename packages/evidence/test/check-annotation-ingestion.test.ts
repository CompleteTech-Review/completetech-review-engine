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

describe('check annotation evidence boundaries', () => {
  it('attributes results to the trusted source and fixes the evidence level', async () => {
    const forged = {
      ...annotation,
      title: 'model_inferred',
      tool: { name: 'forged', version: '9' },
      evidence_level: 'model_inferred',
      app_id: 999,
      check_run_id: 888,
      tier: 2,
    };
    const [result] = await ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds: [4],
      uploads: [],
      reader: {
        async readAnnotations(id) {
          return { ...scope, appId: 3, checkRunId: id, annotations: [forged] };
        },
      },
      toolProvenance: () => provenance,
    });
    expect(result!.checkRun).toEqual({ appId: 3, checkRunId: 4 });
    expect(result!.evidence).toMatchObject({
      evidenceLevel: 'static_tool',
      source: 'static_tool',
      tier: provenance.tier,
      tool: { name: 'checker', version: '1' },
    });
    expect(JSON.stringify(result!.evidence)).not.toMatch(/forged|model_inferred|999|888/);
  });

  it('keeps a run held when any one upload cannot be shown unrelated', () => {
    const other = normalizeSarif(
      Buffer.from(
        JSON.stringify({
          version: '2.1.0',
          runs: [{ tool: { driver: { name: 'checker', version: '1' } }, results: [] }],
        }),
      ),
      provenance,
    );
    const unrelated = {
      ...scope,
      evidence: upload,
      unrelatedCheckRuns: [{ appId: 3, checkRunId: 4 }],
    };
    const unknown = { ...scope, evidence: other };
    for (const uploads of [
      [unrelated, unknown],
      [unknown, unrelated],
    ]) {
      const [result] = reconcileCheckAnnotations({ ...snapshot(), uploads });
      expect(result).toMatchObject({ countable: [], unresolved: [0] });
    }
  });

  it('does not accept an unrelated claim for a different app with the same run id', () => {
    const [result] = reconcileCheckAnnotations({
      ...snapshot(),
      uploads: [{ ...scope, evidence: upload, unrelatedCheckRuns: [{ appId: 99, checkRunId: 4 }] }],
    });
    expect(result).toMatchObject({ countable: [], unresolved: [0] });
  });

  it('holds an upload with no results because overlap is still unknown', () => {
    const empty = { ...upload, results: [] };
    const [result] = reconcileCheckAnnotations({
      ...snapshot(),
      uploads: [{ ...scope, evidence: empty }],
    });
    expect(result).toMatchObject({ countable: [], unresolved: [0] });
  });

  it('gives the same answer whatever order runs arrive in', () => {
    const value = snapshot();
    const second = {
      ...value.runs[0]!,
      provenance: { ...provenance, appId: 7, checkRunId: 8 },
      annotations: [{ ...annotation, message: 'second diagnostic' }],
    };
    const uploads = [
      { ...scope, evidence: upload, unrelatedCheckRuns: [{ appId: 7, checkRunId: 8 }] },
    ];
    const summary = (runs: typeof value.runs) =>
      reconcileCheckAnnotations({ ...value, runs, uploads })
        .map((r) => [r.checkRun.checkRunId, r.countable, r.unresolved])
        .sort();
    expect(summary([value.runs[0]!, second])).toEqual(summary([second, value.runs[0]!]));
    expect(summary([value.runs[0]!, second])).toEqual([
      [4, [], [0]],
      [8, [0], []],
    ]);
  });

  it('does not mutate the caller snapshot and returns frozen output', () => {
    const value = snapshot();
    const before = JSON.stringify(value);
    const results = reconcileCheckAnnotations(value);
    expect(JSON.stringify(value)).toBe(before);
    expect(Object.isFrozen(results)).toBe(true);
    expect(Object.isFrozen(results[0]!.countable)).toBe(true);
    expect(Object.isFrozen(results[0]!.unresolved)).toBe(true);
  });

  it('rejects invalid unrelated-run claims', () => {
    for (const unrelatedCheckRuns of [
      [{ appId: 0, checkRunId: 4 }],
      [{ appId: 3, checkRunId: 1.5 }],
      'run 4' as never,
    ])
      expect(() =>
        reconcileCheckAnnotations({
          ...snapshot(),
          uploads: [{ ...scope, evidence: upload, unrelatedCheckRuns }],
        }),
      ).toThrow();
  });
});

describe('check annotation ingestion refusals', () => {
  const reader = (overrides: Record<string, unknown> = {}) => {
    const calls: number[] = [];
    return {
      calls,
      async readAnnotations(id: number) {
        calls.push(id);
        return { ...scope, appId: 3, checkRunId: id, annotations: [annotation], ...overrides };
      },
    };
  };
  const input = (r: ReturnType<typeof reader>, extra: Record<string, unknown> = {}) => ({
    scope,
    complete: true,
    checkRunIds: [4],
    uploads: [],
    reader: r,
    toolProvenance: () => provenance,
    ...extra,
  });

  it('reads nothing for an incomplete snapshot, bad ids, duplicates or a bad scope', async () => {
    for (const extra of [
      { complete: false },
      { checkRunIds: [0] },
      { checkRunIds: [4, 4] },
      { checkRunIds: Array.from({ length: 101 }, (_, i) => i + 1) },
      { scope: { ...scope, headSha: 'main' } },
    ]) {
      const r = reader();
      await expect(ingestCheckAnnotations(input(r, extra))).rejects.toThrow();
      expect(r.calls).toEqual([]);
    }
  });

  it('refuses a read that answers for another run, head or installation', async () => {
    for (const overrides of [
      { checkRunId: 5 },
      { headSha: 'c'.repeat(40) },
      { installationId: 77 },
      { appId: 0 },
    ])
      await expect(ingestCheckAnnotations(input(reader(overrides)))).rejects.toThrow();
  });

  it('yields no partial result when a later read fails', async () => {
    const calls: number[] = [];
    await expect(
      ingestCheckAnnotations({
        ...input(reader()),
        checkRunIds: [4, 5],
        reader: {
          async readAnnotations(id: number) {
            calls.push(id);
            if (id === 5) throw new Error('read failed');
            return { ...scope, appId: 3, checkRunId: id, annotations: [annotation] };
          },
        },
      }),
    ).rejects.toThrow('read failed');
    expect(calls).toEqual([4, 5]);
  });

  it('forwards the abort signal to the reader', async () => {
    const controller = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    await ingestCheckAnnotations(
      {
        ...input(reader()),
        reader: {
          async readAnnotations(id: number, _sha: string, signal?: AbortSignal) {
            seen.push(signal);
            return { ...scope, appId: 3, checkRunId: id, annotations: [] };
          },
        },
      },
      controller.signal,
    );
    expect(seen).toEqual([controller.signal]);
  });

  it('rejects oversized totals across runs before reading another run', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({
      ...annotation,
      start_line: i + 1,
      end_line: i + 1,
    }));
    const r = reader({ annotations: many });
    await expect(
      ingestCheckAnnotations({
        ...input(r),
        checkRunIds: [4, 5, 6],
      }),
    ).rejects.toMatchObject({ reason: 'size_limit' });
    expect(r.calls).toEqual([4, 5]);
  });

  it('rejects malformed annotation lists', async () => {
    await expect(
      ingestCheckAnnotations(input(reader({ annotations: 'not a list' }))),
    ).rejects.toThrow();
  });

  it('refuses uploads from another scope without counting anything', async () => {
    await expect(
      ingestCheckAnnotations(
        input(reader(), {
          uploads: [{ ...scope, repositoryId: 99, evidence: upload }],
        }),
      ),
    ).rejects.toThrow();
  });
});
