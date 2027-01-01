import { describe, expect, it, vi } from 'vitest';
import {
  ingestCheckAnnotationsWithInventoryRecheck,
  type AnnotationInventoryBinding,
  type AnnotationInventorySource,
} from '../src/annotation-inventory-recheck.js';
import type {
  AnnotationScope,
  AnnotationUpload,
  CheckAnnotationReader,
} from '../src/check-annotation-ingestion.js';
import { normalizeSarif, type TrustedToolProvenance } from '../src/sarif.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

const SCOPE_A: AnnotationScope = {
  installationId: 10,
  repositoryId: 20,
  headSha: HEAD_A,
};

const SCOPE_B: AnnotationScope = {
  installationId: 10,
  repositoryId: 20,
  headSha: HEAD_B,
};

const TOOL_A: TrustedToolProvenance = {
  toolName: 'tool-a',
  toolVersion: '1.0.0',
  tier: 1,
};

const TOOL_B: TrustedToolProvenance = {
  toolName: 'tool-b',
  toolVersion: '2.0.0',
  tier: 1,
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUpload(
  scope: AnnotationScope,
  path: string,
  line: number,
  message: string,
  unrelatedCheckRuns?: readonly { readonly appId: number; readonly checkRunId: number }[],
): AnnotationUpload {
  const sarif = {
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'uploaded-tool', version: '1.0.0' } },
        results: [
          {
            ruleId: 'rule-1',
            level: 'error',
            message: { text: message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: path },
                  region: { startLine: line, endLine: line },
                },
              },
            ],
          },
        ],
      },
    ],
  };
  return {
    ...scope,
    evidence: normalizeSarif(Buffer.from(JSON.stringify(sarif)), {
      toolName: 'uploaded-tool',
      toolVersion: '1.0.0',
      tier: 1,
    }),
    ...(unrelatedCheckRuns !== undefined ? { unrelatedCheckRuns } : {}),
  };
}

function makeBinding(
  overrides: Partial<AnnotationInventoryBinding> = {},
): AnnotationInventoryBinding {
  return {
    revision: 'rev-1',
    scope: SCOPE_A,
    complete: true,
    checkRunIds: [101, 102],
    uploads: [],
    toolProvenance: (appId) => (appId === 1 ? TOOL_A : TOOL_B),
    ...overrides,
  };
}

function makeReader(
  runs: Record<
    number,
    {
      scope?: AnnotationScope;
      appId: number;
      annotations: readonly unknown[];
    }
  >,
): CheckAnnotationReader {
  return {
    async readAnnotations(id) {
      const entry = runs[id];
      if (!entry) throw new Error(`unexpected run ${id}`);
      return {
        ...(entry.scope ?? SCOPE_A),
        appId: entry.appId,
        checkRunId: id,
        annotations: entry.annotations,
      };
    },
  };
}

const DEFAULT_RUNS = {
  101: {
    appId: 1,
    annotations: [
      {
        path: 'src/a.ts',
        start_line: 10,
        end_line: 10,
        annotation_level: 'failure',
        message: 'Finding A',
      },
    ],
  },
  102: {
    appId: 2,
    annotations: [
      {
        path: 'src/b.ts',
        start_line: 20,
        end_line: 20,
        annotation_level: 'warning',
        message: 'Finding B',
      },
    ],
  },
};

describe('ingestCheckAnnotationsWithInventoryRecheck', () => {
  it('returns reconciled results for an unchanged repeat', async () => {
    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1' }))
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1' }));

    const result = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });

    expect(readBinding).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('reconciled');
    if (result.status !== 'reconciled') return;
    expect(result.revision).toBe('rev-1');
    expect(result.scope).toEqual(SCOPE_A);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]?.countable).toEqual([0]);
    expect(result.results[0]?.unresolved).toEqual([]);
    expect(result.results[0]?.evidence.tool).toEqual({ name: 'tool-a', version: '1.0.0' });
    expect(result.results[1]?.countable).toEqual([0]);
    expect(result.results[1]?.unresolved).toEqual([]);
    expect(result.results[1]?.evidence.tool).toEqual({ name: 'tool-b', version: '2.0.0' });
  });

  it('returns uncertain when an upload arrives during the second read and does not double-count on a fresh retry', async () => {
    const secondRead = deferred<Awaited<ReturnType<CheckAnnotationReader['readAnnotations']>>>();
    let currentBinding = makeBinding({
      revision: 'rev-1',
      uploads: [],
    });
    const source: AnnotationInventorySource = {
      async readBinding() {
        return currentBinding;
      },
    };
    const reader: CheckAnnotationReader = {
      async readAnnotations(id) {
        if (id === 101) {
          return {
            ...SCOPE_A,
            appId: 1,
            checkRunId: 101,
            annotations: DEFAULT_RUNS[101].annotations,
          };
        }
        return secondRead.promise;
      },
    };

    const firstAttempt = ingestCheckAnnotationsWithInventoryRecheck({ source, reader });
    await vi.waitFor(() => expect(secondRead.promise).toBeDefined());
    // Wait until the first run finished and second read is pending.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Upload overlapping run 101 arrives while run 102 is being read.
    currentBinding = makeBinding({
      revision: 'rev-2',
      uploads: [makeUpload(SCOPE_A, 'src/a.ts', 10, 'Finding A', [{ appId: 2, checkRunId: 102 }])],
    });
    secondRead.resolve({
      ...SCOPE_A,
      appId: 2,
      checkRunId: 102,
      annotations: DEFAULT_RUNS[102].annotations,
    });

    const firstResult = await firstAttempt;
    expect(firstResult).toEqual({ status: 'uncertain', reason: 'revision_changed' });

    // Fresh retry against the updated binding classifies run 101 as unresolved
    // (cannot be double-counted with the upload) while run 102 remains countable.
    const retryResult = await ingestCheckAnnotationsWithInventoryRecheck({
      source,
      reader: makeReader(DEFAULT_RUNS),
    });

    expect(retryResult.status).toBe('reconciled');
    if (retryResult.status !== 'reconciled') return;
    expect(retryResult.revision).toBe('rev-2');
    expect(retryResult.results[0]?.checkRun).toEqual({ appId: 1, checkRunId: 101 });
    expect(retryResult.results[0]?.countable).toEqual([]);
    expect(retryResult.results[0]?.unresolved).toEqual([0]);
    expect(retryResult.results[1]?.checkRun).toEqual({ appId: 2, checkRunId: 102 });
    expect(retryResult.results[1]?.countable).toEqual([0]);
    expect(retryResult.results[1]?.unresolved).toEqual([]);
  });

  it('returns uncertain with scope_changed when head SHA changes before final verification', async () => {
    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1', scope: SCOPE_A }))
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-2', scope: SCOPE_B }));

    const result = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });

    expect(result).toEqual({ status: 'uncertain', reason: 'scope_changed' });
  });

  it('returns uncertain when a run is withdrawn even if revision was not bumped', async () => {
    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1', checkRunIds: [101, 102] }))
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1', checkRunIds: [101] }));

    const result = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });

    expect(result).toEqual({ status: 'uncertain', reason: 'revision_changed' });
  });

  it('returns uncertain when the reread is incomplete', async () => {
    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1', complete: true }))
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1', complete: false }));

    const result = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });

    expect(result).toEqual({ status: 'uncertain', reason: 'incomplete_snapshot' });
  });

  it('returns uncertain without reading annotations when the initial snapshot is incomplete', async () => {
    const readAnnotations = vi.fn<CheckAnnotationReader['readAnnotations']>();
    const result = await ingestCheckAnnotationsWithInventoryRecheck({
      source: {
        async readBinding() {
          return makeBinding({ complete: false });
        },
      },
      reader: { readAnnotations },
    });

    expect(result).toEqual({ status: 'uncertain', reason: 'incomplete_snapshot' });
    expect(readAnnotations).not.toHaveBeenCalled();
  });

  it('returns uncertain when the binding source is unavailable on initial or final read', async () => {
    const readAnnotations = vi.fn<CheckAnnotationReader['readAnnotations']>();
    const initialUnavailable = await ingestCheckAnnotationsWithInventoryRecheck({
      source: {
        async readBinding() {
          throw new Error('source down');
        },
      },
      reader: { readAnnotations },
    });
    expect(initialUnavailable).toEqual({ status: 'uncertain', reason: 'source_unavailable' });
    expect(readAnnotations).not.toHaveBeenCalled();

    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1' }))
      .mockRejectedValueOnce(new Error('source down'));

    const finalUnavailable = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });
    expect(finalUnavailable).toEqual({ status: 'uncertain', reason: 'source_unavailable' });
  });

  it('returns uncertain for invalid binding revision on initial or final read', async () => {
    const initialInvalid = await ingestCheckAnnotationsWithInventoryRecheck({
      source: {
        async readBinding() {
          return makeBinding({ revision: '   ' });
        },
      },
      reader: makeReader(DEFAULT_RUNS),
    });
    expect(initialInvalid).toEqual({ status: 'uncertain', reason: 'invalid_binding' });

    const readBinding = vi
      .fn<AnnotationInventorySource['readBinding']>()
      .mockResolvedValueOnce(makeBinding({ revision: 'rev-1' }))
      .mockResolvedValueOnce(makeBinding({ revision: '' }));

    const finalInvalid = await ingestCheckAnnotationsWithInventoryRecheck({
      source: { readBinding },
      reader: makeReader(DEFAULT_RUNS),
    });
    expect(finalInvalid).toEqual({ status: 'uncertain', reason: 'invalid_binding' });
  });

  it('propagates cancellation during final verification even if the source ignores AbortSignal', async () => {
    const controller = new AbortController();
    const finalBindingDeferred = deferred<AnnotationInventoryBinding>();
    const abortReason = new Error('cancelled during final check');
    let calls = 0;

    const source: AnnotationInventorySource = {
      async readBinding() {
        calls += 1;
        if (calls === 1) return makeBinding({ revision: 'rev-1' });
        return finalBindingDeferred.promise;
      },
    };

    const task = ingestCheckAnnotationsWithInventoryRecheck(
      { source, reader: makeReader(DEFAULT_RUNS) },
      controller.signal,
    );

    await vi.waitFor(() => expect(calls).toBe(2));
    controller.abort(abortReason);
    finalBindingDeferred.resolve(makeBinding({ revision: 'rev-1' }));

    await expect(task).rejects.toBe(abortReason);
  });

  it('propagates cancellation when the final read rejects after abort instead of returning source_unavailable', async () => {
    const controller = new AbortController();
    const finalBindingDeferred = deferred<AnnotationInventoryBinding>();
    const abortReason = new Error('aborted');
    let calls = 0;

    const source: AnnotationInventorySource = {
      async readBinding() {
        calls += 1;
        if (calls === 1) return makeBinding({ revision: 'rev-1' });
        return finalBindingDeferred.promise;
      },
    };

    const task = ingestCheckAnnotationsWithInventoryRecheck(
      { source, reader: makeReader(DEFAULT_RUNS) },
      controller.signal,
    );

    await vi.waitFor(() => expect(calls).toBe(2));
    controller.abort(abortReason);
    finalBindingDeferred.reject(new Error('network error after abort'));

    await expect(task).rejects.toBe(abortReason);
  });
});
