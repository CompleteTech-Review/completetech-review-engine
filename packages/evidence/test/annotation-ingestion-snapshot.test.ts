import { describe, expect, it } from 'vitest';
import { normalizeSarif } from '../src/sarif.js';
import {
  ingestCheckAnnotations,
  type AnnotationScope,
  type AnnotationUpload,
} from '../src/check-annotation-ingestion.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeScope = (overrides: Partial<AnnotationScope> = {}): AnnotationScope => ({
  installationId: 1,
  repositoryId: 2,
  headSha: 'a'.repeat(40),
  ...overrides,
});

const makeProvenance = (appId: number, checkRunId: number) => ({
  appId,
  checkRunId,
  toolName: `checker-${appId}`,
  toolVersion: '1.0.0',
  tier: 1 as const,
});

const makeAnnotation = (overrides: Record<string, unknown> = {}) => ({
  path: 'src/a.ts',
  start_line: 5,
  end_line: 5,
  message: 'diagnostic',
  annotation_level: 'warning',
  ...overrides,
});

const makeUploadEvidence = (message = 'diagnostic') =>
  normalizeSarif(
    Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: 'checker-3', version: '1.0.0' } },
            results: [
              {
                ruleId: 'rule-1',
                level: 'warning',
                message: { text: message },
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
    makeProvenance(3, 4),
  );

describe('ingestCheckAnnotations snapshot preservation', () => {
  it('preserves ordered checkRunIds, scope, uploads, unrelated attestations and detached annotations across deferred reads', async () => {
    const scope = makeScope();
    const checkRunIds = [4, 5];
    const unrelatedCheckRuns = [{ appId: 3, checkRunId: 5 }];
    const uploads: AnnotationUpload[] = [
      {
        ...scope,
        evidence: makeUploadEvidence(),
        unrelatedCheckRuns,
      },
    ];
    const firstAnnotations = [makeAnnotation({ message: 'diagnostic' })];
    const secondAnnotations = [
      makeAnnotation({ message: 'second diagnostic', start_line: 9, end_line: 9 }),
    ];

    const calls: Array<{ id: number; headSha: string }> = [];
    const firstRead = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();
    const secondRead = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();

    const task = ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds,
      uploads,
      reader: {
        readAnnotations(id, headSha) {
          calls.push({ id, headSha });
          return id === 4 ? firstRead.promise : secondRead.promise;
        },
      },
      toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
    });

    // Only the first run should have been dispatched before the first promise settles.
    expect(calls).toEqual([{ id: 4, headSha: 'a'.repeat(40) }]);

    // Mutate caller inputs while the first read is still pending.
    checkRunIds.push(6, 7);
    (scope as { headSha: string }).headSha = 'b'.repeat(40);
    (scope as { repositoryId: number }).repositoryId = 999;
    uploads.pop();
    unrelatedCheckRuns.length = 0;

    firstRead.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 4,
      annotations: firstAnnotations,
    });

    // Wait until the second read is dispatched.
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([
      { id: 4, headSha: 'a'.repeat(40) },
      { id: 5, headSha: 'a'.repeat(40) },
    ]);

    // Rewrite the first run's returned annotations before resolving the second run.
    (firstAnnotations[0] as { message: string }).message = 'rewritten after read';
    firstAnnotations.push(makeAnnotation({ message: 'injected late' }));

    secondRead.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 5,
      annotations: secondAnnotations,
    });

    const results = await task;

    // No additional runs were read.
    expect(calls).toEqual([
      { id: 4, headSha: 'a'.repeat(40) },
      { id: 5, headSha: 'a'.repeat(40) },
    ]);

    // Original attribution and captured annotations stay intact.
    const run4 = results.find((r) => r.checkRun.checkRunId === 4)!;
    const run5 = results.find((r) => r.checkRun.checkRunId === 5)!;
    expect(run4.checkRun).toEqual({ appId: 3, checkRunId: 4 });
    expect(run4.evidence.tool).toEqual({ name: 'checker-3', version: '1.0.0' });
    expect(run4.evidence.results).toHaveLength(1);
    expect(run4.evidence.results[0]!.message).toBe('diagnostic');
    // Removing the overlapping upload mid-flight must not make run 4 countable.
    expect(run4.countable).toEqual([]);
    expect(run4.unresolved).toEqual([0]);

    // Run 5 kept its captured unrelated-run attestation even after the caller cleared the array.
    expect(run5.checkRun).toEqual({ appId: 3, checkRunId: 5 });
    expect(run5.evidence.results[0]!.message).toBe('second diagnostic');
    expect(run5.countable).toEqual([0]);
    expect(run5.unresolved).toEqual([]);
  });

  it('keeps an upload-overlap hold when the caller mutates upload evidence fields mid-flight', async () => {
    const scope = makeScope();
    const baseEvidence = makeUploadEvidence('original');
    const mutableResult = { ...baseEvidence.results[0]! };
    const uploadEvidence = {
      ...baseEvidence,
      tool: { ...baseEvidence.tool },
      results: [mutableResult],
    };
    const uploads: AnnotationUpload[] = [{ ...scope, evidence: uploadEvidence }];
    const deferred = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();

    const task = ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds: [4],
      uploads,
      reader: {
        readAnnotations() {
          return deferred.promise;
        },
      },
      toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
    });

    // Mutate the upload entry in place while the read is pending.
    (uploads[0] as { unrelatedCheckRuns?: unknown }).unrelatedCheckRuns = [
      { appId: 3, checkRunId: 4 },
    ];
    mutableResult.message = 'mutated';
    uploadEvidence.results.pop();

    deferred.resolve({
      ...scope,
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation({ message: 'original' })],
    });

    const [result] = await task;
    expect(result!.countable).toEqual([]);
    expect(result!.unresolved).toEqual([0]);
  });

  it('rejects invalid uploads before dispatching any reader call', async () => {
    const calls: number[] = [];
    await expect(
      ingestCheckAnnotations({
        scope: makeScope(),
        complete: true,
        checkRunIds: [4],
        uploads: [{ ...makeScope({ repositoryId: 99 }), evidence: makeUploadEvidence() }],
        reader: {
          async readAnnotations(id) {
            calls.push(id);
            return { ...makeScope(), appId: 3, checkRunId: id, annotations: [] };
          },
        },
        toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_provenance' });
    expect(calls).toEqual([]);
  });

  it('refuses a reader response whose headSha matches a mutated caller scope instead of the captured scope', async () => {
    const scope = makeScope();
    const deferred = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();

    const task = ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds: [4],
      uploads: [],
      reader: {
        readAnnotations() {
          return deferred.promise;
        },
      },
      toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
    });

    (scope as { headSha: string }).headSha = 'c'.repeat(40);
    deferred.resolve({
      ...makeScope({ headSha: 'c'.repeat(40) }),
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation()],
    });

    await expect(task).rejects.toMatchObject({ reason: 'invalid_provenance' });
  });

  it('preserves trusted tool provenance snapshot even if caller mutates returned provenance object', async () => {
    const scope = makeScope();
    const provenance = { toolName: 'trusted-tool', toolVersion: '1.2.3', tier: 1 as const };
    const first = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();
    const second = createDeferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      appId: number;
      checkRunId: number;
      annotations: unknown[];
    }>();

    const task = ingestCheckAnnotations({
      scope,
      complete: true,
      checkRunIds: [4, 5],
      uploads: [],
      reader: {
        readAnnotations(id) {
          return id === 4 ? first.promise : second.promise;
        },
      },
      toolProvenance: () => provenance,
    });

    first.resolve({ ...scope, appId: 3, checkRunId: 4, annotations: [makeAnnotation()] });
    await Promise.resolve();
    await Promise.resolve();

    provenance.toolName = 'mutated-tool';
    provenance.toolVersion = '9.9.9';
    second.resolve({
      ...scope,
      appId: 3,
      checkRunId: 5,
      annotations: [makeAnnotation({ message: 'other' })],
    });

    const results = await task;
    expect(results.find((r) => r.checkRun.checkRunId === 4)!.evidence.tool).toEqual({
      name: 'trusted-tool',
      version: '1.2.3',
    });
    expect(results.find((r) => r.checkRun.checkRunId === 5)!.evidence.tool).toEqual({
      name: 'mutated-tool',
      version: '9.9.9',
    });
  });

  it('preserves cumulative annotation and byte limits across detached runs', async () => {
    const many = Array.from({ length: 1001 }, (_, i) =>
      makeAnnotation({ start_line: i + 1, end_line: i + 1 }),
    );
    const calls: number[] = [];
    await expect(
      ingestCheckAnnotations({
        scope: makeScope(),
        complete: true,
        checkRunIds: [4, 5, 6],
        uploads: [],
        reader: {
          async readAnnotations(id) {
            calls.push(id);
            return { ...makeScope(), appId: 3, checkRunId: id, annotations: many };
          },
        },
        toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
      }),
    ).rejects.toMatchObject({ reason: 'size_limit' });
    expect(calls).toEqual([4, 5]);
  });

  it('keeps upload results plus annotation results bounded by the 2000 result limit before reading', async () => {
    const oversizedUploadResults = Array.from({ length: 2001 }, (_, i) => ({
      ruleId: 'r',
      message: 'm',
      severity: 'low' as const,
      path: 'src/a.ts',
      startLine: i + 1,
      endLine: i + 1,
    }));
    const calls: number[] = [];
    await expect(
      ingestCheckAnnotations({
        scope: makeScope(),
        complete: true,
        checkRunIds: [4],
        uploads: [
          {
            ...makeScope(),
            evidence: {
              ...makeUploadEvidence(),
              results: oversizedUploadResults,
            },
          },
        ],
        reader: {
          async readAnnotations(id) {
            calls.push(id);
            return { ...makeScope(), appId: 3, checkRunId: id, annotations: [] };
          },
        },
        toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
      }),
    ).rejects.toMatchObject({ reason: 'size_limit' });
    expect(calls).toEqual([]);
  });
});
