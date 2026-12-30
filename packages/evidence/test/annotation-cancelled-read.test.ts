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

interface ReaderPayload {
  installationId: number;
  repositoryId: number;
  headSha: string;
  appId: number;
  checkRunId: number;
  annotations: unknown[];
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

async function flushMicrotasks(count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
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

describe('ingestCheckAnnotations cancellation with readers ignoring AbortSignal', () => {
  it('rejects a pre-aborted signal before dispatching the first read or provenance lookup', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled before start');
    controller.abort(reason);

    const readCalls: number[] = [];
    const provenanceCalls: Array<[number, number]> = [];

    await expect(
      ingestCheckAnnotations(
        {
          scope: makeScope(),
          complete: true,
          checkRunIds: [4, 5],
          uploads: [],
          reader: {
            async readAnnotations(id) {
              readCalls.push(id);
              return { ...makeScope(), appId: 3, checkRunId: id, annotations: [makeAnnotation()] };
            },
          },
          toolProvenance: (appId, checkRunId) => {
            provenanceCalls.push([appId, checkRunId]);
            return makeProvenance(appId, checkRunId);
          },
        },
        controller.signal,
      ),
    ).rejects.toBe(reason);

    expect(readCalls).toEqual([]);
    expect(provenanceCalls).toEqual([]);
  });

  it('rejects when aborted during a middle read even if the reader ignores signal and resolves', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled during middle read');
    const reads = new Map<number, Deferred<ReaderPayload>>();
    const readCalls: Array<{ id: number; signal: AbortSignal | undefined }> = [];
    const provenanceCalls: Array<[number, number]> = [];

    const task = ingestCheckAnnotations(
      {
        scope: makeScope(),
        complete: true,
        checkRunIds: [4, 5, 6],
        uploads: [],
        reader: {
          readAnnotations(id, _headSha, signal) {
            readCalls.push({ id, signal });
            const deferred = createDeferred<ReaderPayload>();
            reads.set(id, deferred);
            return deferred.promise;
          },
        },
        toolProvenance: (appId, checkRunId) => {
          provenanceCalls.push([appId, checkRunId]);
          return makeProvenance(appId, checkRunId);
        },
      },
      controller.signal,
    );

    expect(readCalls.map((call) => call.id)).toEqual([4]);
    expect(readCalls[0]!.signal).toBe(controller.signal);

    reads.get(4)!.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation({ message: 'first run' })],
    });
    await flushMicrotasks();

    expect(readCalls.map((call) => call.id)).toEqual([4, 5]);
    expect(provenanceCalls).toEqual([[3, 4]]);

    // Abort while run 5 is in flight; the reader ignores the signal and resolves normally.
    controller.abort(reason);
    reads.get(5)!.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 5,
      annotations: [makeAnnotation({ message: 'second run' })],
    });

    await expect(task).rejects.toBe(reason);
    expect(readCalls.map((call) => call.id)).toEqual([4, 5]);
    expect(provenanceCalls).toEqual([[3, 4]]);
  });

  it('rejects when aborted during the final read even if the reader resolves cleanly', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled during final read');
    const reads = new Map<number, Deferred<ReaderPayload>>();
    const readCalls: number[] = [];
    const provenanceCalls: Array<[number, number]> = [];

    const task = ingestCheckAnnotations(
      {
        scope: makeScope(),
        complete: true,
        checkRunIds: [4, 5],
        uploads: [],
        reader: {
          readAnnotations(id) {
            readCalls.push(id);
            const deferred = createDeferred<ReaderPayload>();
            reads.set(id, deferred);
            return deferred.promise;
          },
        },
        toolProvenance: (appId, checkRunId) => {
          provenanceCalls.push([appId, checkRunId]);
          return makeProvenance(appId, checkRunId);
        },
      },
      controller.signal,
    );

    reads.get(4)!.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation({ message: 'first run' })],
    });
    await flushMicrotasks();

    expect(readCalls).toEqual([4, 5]);
    expect(provenanceCalls).toEqual([[3, 4]]);

    // Abort while the final run is pending, then resolve it anyway.
    controller.abort(reason);
    reads.get(5)!.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 5,
      annotations: [makeAnnotation({ message: 'final run' })],
    });

    await expect(task).rejects.toBe(reason);
    expect(readCalls).toEqual([4, 5]);
    expect(provenanceCalls).toEqual([[3, 4]]);
  });

  it('rejects when cancellation happens during provenance lookup without starting later reads', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled during provenance lookup');
    const reads = new Map<number, Deferred<ReaderPayload>>();
    const readCalls: number[] = [];
    const provenanceCalls: Array<[number, number]> = [];

    const task = ingestCheckAnnotations(
      {
        scope: makeScope(),
        complete: true,
        checkRunIds: [4, 5],
        uploads: [],
        reader: {
          readAnnotations(id) {
            readCalls.push(id);
            const deferred = createDeferred<ReaderPayload>();
            reads.set(id, deferred);
            return deferred.promise;
          },
        },
        toolProvenance: (appId, checkRunId) => {
          provenanceCalls.push([appId, checkRunId]);
          if (checkRunId === 4) controller.abort(reason);
          return makeProvenance(appId, checkRunId);
        },
      },
      controller.signal,
    );

    expect(readCalls).toEqual([4]);
    reads.get(4)!.resolve({
      ...makeScope(),
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation({ message: 'first run' })],
    });

    await expect(task).rejects.toBe(reason);
    expect(readCalls).toEqual([4]);
    expect(provenanceCalls).toEqual([[3, 4]]);
  });

  it('preserves provenance checks, upload overlap holds, and unrelated attribution on uncancelled reads', async () => {
    const controller = new AbortController();
    const scope = makeScope();
    const uploads: AnnotationUpload[] = [
      {
        ...scope,
        evidence: makeUploadEvidence('diagnostic'),
        unrelatedCheckRuns: [{ appId: 7, checkRunId: 5 }],
      },
    ];
    const reads = new Map<number, Deferred<ReaderPayload>>();
    const seenSignals: Array<AbortSignal | undefined> = [];

    const task = ingestCheckAnnotations(
      {
        scope,
        complete: true,
        checkRunIds: [4, 5],
        uploads,
        reader: {
          readAnnotations(id, _headSha, signal) {
            seenSignals.push(signal);
            const deferred = createDeferred<ReaderPayload>();
            reads.set(id, deferred);
            return deferred.promise;
          },
        },
        toolProvenance: (appId, checkRunId) => makeProvenance(appId, checkRunId),
      },
      controller.signal,
    );

    reads.get(4)!.resolve({
      ...scope,
      appId: 3,
      checkRunId: 4,
      annotations: [makeAnnotation({ message: 'diagnostic' })],
    });
    await flushMicrotasks();

    reads.get(5)!.resolve({
      ...scope,
      appId: 7,
      checkRunId: 5,
      annotations: [
        makeAnnotation({
          message: 'independent finding',
          start_line: 12,
          end_line: 12,
          title: 'forged',
          evidence_level: 'model_inferred',
        }),
      ],
    });

    const results = await task;
    expect(seenSignals).toEqual([controller.signal, controller.signal]);

    const overlapping = results.find((r) => r.checkRun.checkRunId === 4)!;
    const unrelated = results.find((r) => r.checkRun.checkRunId === 5)!;

    expect(overlapping.checkRun).toEqual({ appId: 3, checkRunId: 4 });
    expect(overlapping.evidence.tool).toEqual({ name: 'checker-3', version: '1.0.0' });
    expect(overlapping.countable).toEqual([]);
    expect(overlapping.unresolved).toEqual([0]);

    expect(unrelated.checkRun).toEqual({ appId: 7, checkRunId: 5 });
    expect(unrelated.evidence.tool).toEqual({ name: 'checker-7', version: '1.0.0' });
    expect(unrelated.evidence.evidenceLevel).toBe('static_tool');
    expect(unrelated.countable).toEqual([0]);
    expect(unrelated.unresolved).toEqual([]);
  });
});
