import { describe, expect, it } from 'vitest';
import {
  CHECK_ANNOTATION_BATCH_SIZE,
  CHECK_OUTPUT_TEXT_LIMIT,
  batchCheckAnnotations,
  boundCheckOutputText,
} from '../src/check-output-bounds.js';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
  dashboardRunUrl,
  type CheckRunAnnotation,
  type CheckRunCreateRequest,
  type CheckRunOutput,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';

const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const runId = '0123456789abcdef0123456789abcdef';
const externalId = `run:${runId}`;
const detailsUrl = dashboardRunUrl(origin, runId);
const checkId = 42;
const TOTAL_ANNOTATIONS = 101;

function createDeterministicClock() {
  const timestamps = [
    '2026-11-17T12:00:00.000Z',
    '2026-11-17T12:00:05.000Z',
    '2026-11-17T12:00:10.000Z',
    '2026-11-17T12:00:15.000Z',
  ];
  let index = 0;
  return () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]!);
}

function makeAnnotations(count: number): CheckRunAnnotation[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/file-${index}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: index % 3 === 0 ? 'failure' : index % 3 === 1 ? 'warning' : 'notice',
    message: `Finding ${index + 1}`,
  }));
}

function annotationIdentity(annotation: CheckRunAnnotation): string {
  return `${annotation.path}:${annotation.start_line}-${annotation.end_line}:${annotation.annotation_level}:${annotation.message}`;
}

function annotationsEqual(a: CheckRunAnnotation, b: CheckRunAnnotation): boolean {
  return (
    a.path === b.path &&
    a.start_line === b.start_line &&
    a.end_line === b.end_line &&
    a.annotation_level === b.annotation_level &&
    a.message === b.message
  );
}

const oversizedUnicodeSummary = `Summary: ${'🌱'.repeat(CHECK_OUTPUT_TEXT_LIMIT)}`;
const oversizedUnicodeText = `Details: ${'🧪'.repeat(CHECK_OUTPUT_TEXT_LIMIT)}`;
const expectedBoundedSummary = boundCheckOutputText(oversizedUnicodeSummary);
const expectedBoundedText = boundCheckOutputText(oversizedUnicodeText);

const composedOversized = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    output: {
      title: AGGREGATE_CHECK_NAME,
      summary: oversizedUnicodeSummary,
      text: oversizedUnicodeText,
    },
  },
};

type ExpectedCheck = Readonly<{
  id: number;
  headSha: string;
  name: string;
  externalId: string;
  detailsUrl: string;
  status: 'in_progress';
}>;

type RecordedCall =
  | { kind: 'create'; request: CheckRunCreateRequest }
  | { kind: 'get'; id: number }
  | {
      kind: 'appendAnnotations';
      attempt: number;
      id: number;
      output: CheckRunOutput;
      annotations: readonly CheckRunAnnotation[];
      expectedCheck: ExpectedCheck | undefined;
    }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

interface RecordedBatchPatch {
  readonly attempt: number;
  readonly batchNumberInAttempt: number;
  readonly globalBatchNumber: number;
  readonly batchSize: number;
  readonly items: readonly CheckRunAnnotation[];
  readonly output: CheckRunOutput;
  readonly expectedCheck: ExpectedCheck | undefined;
  readonly appliedRemotely: boolean;
  readonly acknowledged: boolean;
}

interface RemoteReadback {
  readonly complete: boolean;
  readonly record: CheckRunRecord;
  readonly reportedAnnotationCount: number;
  readonly annotations: readonly CheckRunAnnotation[];
}

interface BatchWriterOptions {
  readonly loseAckOnGlobalBatch?: number;
  readonly timeoutWithoutApplyOnGlobalBatch?: number;
  readonly loseAckOnTerminalUpdate?: boolean;
  readonly initialRecord?: CheckRunRecord;
}

function createBatchRecordingWriter(options: BatchWriterOptions = {}) {
  const calls: RecordedCall[] = [];
  const batchPatches: RecordedBatchPatch[] = [];
  const remoteAnnotations: CheckRunAnnotation[] = [];
  let current: CheckRunRecord | undefined = options.initialRecord;
  let lastRemoteOutput: CheckRunOutput | undefined;
  let terminalUpdateCount = 0;
  let appendAttempt = 0;
  let globalBatchCounter = 0;
  let nextGetTamper: ((record: CheckRunRecord) => CheckRunRecord) | undefined;
  let nextAppendDrift: Partial<CheckRunRecord> | undefined;
  let onNextGet: ((record: CheckRunRecord) => void) | undefined;

  let acknowledgedAnnotationCount = 0;
  let uncertainBatchBounds: { readonly start: number; readonly end: number } | undefined;

  const writer: CheckRunWriter = {
    async create(request, signal) {
      signal?.throwIfAborted();
      calls.push({ kind: 'create', request });
      current = Object.freeze({
        id: checkId,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      });
      return current;
    },

    async get(id, signal) {
      signal?.throwIfAborted();
      calls.push({ kind: 'get', id });
      if (!current) {
        throw new Error(`check run ${id} not found`);
      }
      const record = nextGetTamper ? nextGetTamper(current) : current;
      nextGetTamper = undefined;
      if (onNextGet) {
        const hook = onNextGet;
        onNextGet = undefined;
        hook(record);
      }
      return record;
    },

    async appendAnnotations(id, output, annotations, signal, expectedCheck) {
      signal?.throwIfAborted();
      appendAttempt += 1;
      const attempt = appendAttempt;
      const snapshotOutput: CheckRunOutput = Object.freeze({ ...output });
      const snapshotAnnotations = annotations.map((item) => Object.freeze({ ...item }));
      calls.push({
        kind: 'appendAnnotations',
        attempt,
        id,
        output: snapshotOutput,
        annotations: snapshotAnnotations,
        expectedCheck: expectedCheck ? Object.freeze({ ...expectedCheck }) : undefined,
      });

      if (!current || current.id !== id) {
        throw new Error(`check run ${id} does not exist`);
      }

      const observed = nextAppendDrift ? { ...current, ...nextAppendDrift } : current;
      nextAppendDrift = undefined;
      if (
        expectedCheck &&
        (observed.id !== expectedCheck.id ||
          observed.headSha !== expectedCheck.headSha ||
          observed.name !== expectedCheck.name ||
          observed.externalId !== expectedCheck.externalId ||
          observed.detailsUrl !== expectedCheck.detailsUrl ||
          observed.status !== expectedCheck.status)
      ) {
        throw new Error('preflight continuity mismatch before annotation batch');
      }

      const batches = batchCheckAnnotations(snapshotAnnotations);
      let attemptOffset = 0;

      for (let index = 0; index < batches.length; index += 1) {
        signal?.throwIfAborted();
        const batch = batches[index]!;
        globalBatchCounter += 1;
        const globalBatchNumber = globalBatchCounter;
        const batchStart = acknowledgedAnnotationCount;
        const batchEnd = batchStart + batch.length;

        if (options.timeoutWithoutApplyOnGlobalBatch === globalBatchNumber) {
          uncertainBatchBounds = { start: batchStart, end: batchEnd };
          batchPatches.push(
            Object.freeze({
              attempt,
              batchNumberInAttempt: index + 1,
              globalBatchNumber,
              batchSize: batch.length,
              items: batch,
              output: snapshotOutput,
              expectedCheck,
              appliedRemotely: false,
              acknowledged: false,
            }),
          );
          throw new Error(
            `annotation batch ${globalBatchNumber} transport timeout; remote state uncertain`,
          );
        }

        remoteAnnotations.push(...batch);
        lastRemoteOutput = snapshotOutput;

        if (options.loseAckOnGlobalBatch === globalBatchNumber) {
          uncertainBatchBounds = { start: batchStart, end: batchEnd };
          batchPatches.push(
            Object.freeze({
              attempt,
              batchNumberInAttempt: index + 1,
              globalBatchNumber,
              batchSize: batch.length,
              items: batch,
              output: snapshotOutput,
              expectedCheck,
              appliedRemotely: true,
              acknowledged: false,
            }),
          );
          throw new Error(
            `annotation batch ${globalBatchNumber} acknowledgement lost after remote acceptance`,
          );
        }

        acknowledgedAnnotationCount += batch.length;
        attemptOffset += batch.length;
        batchPatches.push(
          Object.freeze({
            attempt,
            batchNumberInAttempt: index + 1,
            globalBatchNumber,
            batchSize: batch.length,
            items: batch,
            output: snapshotOutput,
            expectedCheck,
            appliedRemotely: true,
            acknowledged: true,
          }),
        );
      }

      expect(attemptOffset).toBe(snapshotAnnotations.length);
    },

    async update(id, request, signal) {
      signal?.throwIfAborted();
      calls.push({ kind: 'update', id, request });
      if (!current || current.id !== id) {
        throw new Error(`check run ${id} not found`);
      }
      if (request.status === 'completed') {
        terminalUpdateCount += 1;
        lastRemoteOutput = Object.freeze({ ...request.output });
      }
      current = Object.freeze({
        id,
        name: current.name,
        headSha: current.headSha,
        externalId: current.externalId,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
        detailsUrl: request.details_url,
      });
      if (request.status === 'completed' && options.loseAckOnTerminalUpdate) {
        throw new Error('terminal completion acknowledgement lost after remote acceptance');
      }
      return current;
    },
  };

  return {
    writer,
    calls,
    batchPatches,
    get currentRecord() {
      return current;
    },
    get remoteAnnotations(): readonly CheckRunAnnotation[] {
      return Object.freeze(remoteAnnotations.map((item) => Object.freeze({ ...item })));
    },
    get lastRemoteOutput() {
      return lastRemoteOutput;
    },
    get terminalUpdateCount() {
      return terminalUpdateCount;
    },
    get acknowledgedAnnotationCount() {
      return acknowledgedAnnotationCount;
    },
    get uncertainBatchBounds() {
      return uncertainBatchBounds;
    },
    applyLateInFlightBatch(items: readonly CheckRunAnnotation[]) {
      remoteAnnotations.push(...items.map((item) => Object.freeze({ ...item })));
    },
    tamperNextGet(fn: (record: CheckRunRecord) => CheckRunRecord) {
      nextGetTamper = fn;
    },
    driftNextAppend(patch: Partial<CheckRunRecord>) {
      nextAppendDrift = patch;
    },
    hookNextGet(fn: (record: CheckRunRecord) => void) {
      onNextGet = fn;
    },
    readback(overrides?: Partial<RemoteReadback>): RemoteReadback {
      if (!current) {
        throw new Error('cannot read back check run before creation');
      }
      const annotationsSnapshot = Object.freeze(
        remoteAnnotations.map((item) => Object.freeze({ ...item })),
      );
      return Object.freeze({
        complete: true,
        record: current,
        reportedAnnotationCount: annotationsSnapshot.length,
        annotations: annotationsSnapshot,
        ...overrides,
      });
    },
  };
}

type ReconciliationResult =
  | Readonly<{
      outcome: 'confirmed';
      existing: Readonly<{ id: number; status: 'in_progress' }>;
      confirmedCount: number;
      pendingAnnotations: readonly CheckRunAnnotation[];
    }>
  | Readonly<{
      outcome: 'already_completed';
      existing: Readonly<{ id: number; status: 'completed' }>;
      confirmedCount: number;
      pendingAnnotations: readonly [];
    }>
  | Readonly<{
      outcome: 'inconclusive';
      reason:
        | 'incomplete_readback'
        | 'identity_drift'
        | 'unexpected_status'
        | 'unexpected_terminal_state'
        | 'annotation_mismatch'
        | 'uncertain_batch_unconfirmed';
      detail: string;
    }>;

function reconcileAnnotationRestart(params: {
  readonly checkRunId: number;
  readonly runId: string;
  readonly headSha: string;
  readonly dashboardOrigin: string;
  readonly expectedConclusion: 'failure' | 'success' | 'neutral' | 'action_required';
  readonly expectedAnnotations: readonly CheckRunAnnotation[];
  readonly uncertainBatchEnd: number;
  readonly readback: RemoteReadback;
}): ReconciliationResult {
  const expectedUrl = dashboardRunUrl(params.dashboardOrigin, params.runId);
  const expectedExternalId = `run:${params.runId}`;
  const { readback, expectedAnnotations } = params;

  if (!readback.complete || readback.annotations.length !== readback.reportedAnnotationCount) {
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'incomplete_readback',
      detail: 'readback is incomplete or annotation count disagrees with returned items',
    });
  }

  const { record } = readback;
  if (
    record.id !== params.checkRunId ||
    record.name !== AGGREGATE_CHECK_NAME ||
    record.headSha !== params.headSha ||
    record.externalId !== expectedExternalId ||
    record.detailsUrl !== expectedUrl
  ) {
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'identity_drift',
      detail: 'check run identity, head SHA, run binding, or dashboard URL drifted',
    });
  }

  if (readback.annotations.length > expectedAnnotations.length) {
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'annotation_mismatch',
      detail: 'remote check has more annotations than expected',
    });
  }

  for (let index = 0; index < readback.annotations.length; index += 1) {
    if (!annotationsEqual(readback.annotations[index]!, expectedAnnotations[index]!)) {
      return Object.freeze({
        outcome: 'inconclusive',
        reason: 'annotation_mismatch',
        detail: `remote annotation at index ${index} does not match expected identity or order`,
      });
    }
  }

  if (record.status === 'completed') {
    if (
      record.conclusion === params.expectedConclusion &&
      readback.annotations.length === expectedAnnotations.length
    ) {
      return Object.freeze({
        outcome: 'already_completed',
        existing: Object.freeze({ id: record.id, status: 'completed' as const }),
        confirmedCount: readback.annotations.length,
        pendingAnnotations: Object.freeze([] as const),
      });
    }
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'unexpected_terminal_state',
      detail: 'completed check does not match expected conclusion and full annotation set',
    });
  }

  if (record.status !== 'in_progress' || record.conclusion !== null) {
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'unexpected_status',
      detail: `expected in_progress with null conclusion, observed ${record.status}`,
    });
  }

  if (readback.annotations.length !== params.uncertainBatchEnd) {
    return Object.freeze({
      outcome: 'inconclusive',
      reason: 'uncertain_batch_unconfirmed',
      detail: `expected ${params.uncertainBatchEnd} confirmed annotations through the uncertain batch, observed ${readback.annotations.length}`,
    });
  }

  return Object.freeze({
    outcome: 'confirmed',
    existing: Object.freeze({ id: record.id, status: 'in_progress' as const }),
    confirmedCount: readback.annotations.length,
    pendingAnnotations: Object.freeze(expectedAnnotations.slice(readback.annotations.length)),
  });
}

async function resumeFromReconciliation(
  writer: CheckRunWriter,
  reconciliation: ReconciliationResult,
  clock: () => Date,
  signal?: AbortSignal,
): Promise<CheckRunRecord | undefined> {
  if (reconciliation.outcome === 'inconclusive') {
    return undefined;
  }
  const resumed = createAggregateCheckLifecycle(writer, {
    runId,
    headSha,
    dashboardOrigin: origin,
    existing: reconciliation.existing,
    now: clock,
  });
  if (reconciliation.outcome === 'already_completed') {
    return undefined;
  }
  return resumed.complete(
    {
      ...composedOversized,
      annotations: reconciliation.pendingAnnotations,
    },
    signal,
  );
}

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertBoundedUnicodeOutput(output: CheckRunOutput) {
  expect(output.title).toBe(AGGREGATE_CHECK_NAME);
  expect(output.summary).toBe(expectedBoundedSummary);
  expect(output.text).toBe(expectedBoundedText);
  expect(Array.from(output.summary)).toHaveLength(CHECK_OUTPUT_TEXT_LIMIT);
  expect(Array.from(output.text)).toHaveLength(CHECK_OUTPUT_TEXT_LIMIT);
  expect(output.summary.endsWith('\n… [truncated]')).toBe(true);
  expect(output.text.endsWith('\n… [truncated]')).toBe(true);
  expect(hasLoneSurrogate(output.summary)).toBe(false);
  expect(hasLoneSurrogate(output.text)).toBe(false);
}

function assertCumulativeDistinctAnnotations(
  observed: readonly CheckRunAnnotation[],
  expected: readonly CheckRunAnnotation[],
) {
  expect(observed).toHaveLength(expected.length);
  expect(observed).toEqual(expected);
  const identities = observed.map(annotationIdentity);
  expect(new Set(identities).size).toBe(expected.length);
}

describe('aggregate check annotation restart boundaries', () => {
  it('reconstructs after an uncertain middle batch (50+50 ack lost) with 1 pending annotation, bounded Unicode output, and one terminal conclusion', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    expect(batchCheckAnnotations(annotations).map((batch) => batch.length)).toEqual([50, 50, 1]);

    const store = createBatchRecordingWriter({ loseAckOnGlobalBatch: 2 });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });

    await firstProcess.queue();
    await firstProcess.start();
    expect(firstProcess.checkRunId).toBe(checkId);
    expect(firstProcess.detailsUrl).toBe(detailsUrl);

    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'annotation batch 2 acknowledgement lost after remote acceptance',
    );

    expect(firstProcess.status).toBe('update_uncertain');
    expect(store.acknowledgedAnnotationCount).toBe(50);
    expect(store.uncertainBatchBounds).toEqual({ start: 50, end: 100 });
    expect(store.terminalUpdateCount).toBe(0);
    expect(
      store.batchPatches.map((patch) => [
        patch.batchSize,
        patch.appliedRemotely,
        patch.acknowledged,
      ]),
    ).toEqual([
      [50, true, true],
      [50, true, false],
    ]);

    // First process instance refuses any blind retry with zero side effects.
    const callCountAfterUncertainty = store.calls.length;
    await expect(
      firstProcess.complete({ ...composedOversized, annotations }),
    ).rejects.toMatchObject({ reason: 'transition' });
    expect(store.calls).toHaveLength(callCountAfterUncertainty);

    // Simulated restart: caller reconciles via complete readback.
    const reconciliation = reconcileAnnotationRestart({
      checkRunId: firstProcess.checkRunId!,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: store.uncertainBatchBounds!.end,
      readback: store.readback(),
    });

    expect(reconciliation.outcome).toBe('confirmed');
    if (reconciliation.outcome !== 'confirmed') {
      throw new Error('expected confirmed reconciliation');
    }
    expect(reconciliation.existing).toEqual({ id: checkId, status: 'in_progress' });
    expect(reconciliation.confirmedCount).toBe(100);
    expect(reconciliation.pendingAnnotations).toEqual([annotations[100]]);
    expect(
      batchCheckAnnotations(reconciliation.pendingAnnotations).map((batch) => batch.length),
    ).toEqual([1]);

    // Reconstructed lifecycle completes using caller-reconciled state and only the pending annotation.
    const resumed = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: reconciliation.existing,
      now: clock,
    });
    const completed = await resumed.complete({
      ...composedOversized,
      annotations: reconciliation.pendingAnnotations,
    });

    expect(resumed.status).toBe('completed');
    expect(completed).toEqual({
      id: checkId,
      name: AGGREGATE_CHECK_NAME,
      headSha,
      externalId,
      status: 'completed',
      conclusion: 'failure',
      detailsUrl,
    });

    // Cumulative annotation identity, order, and simulated 50-item batch progression.
    assertCumulativeDistinctAnnotations(store.remoteAnnotations, annotations);
    expect(
      store.batchPatches.map((patch) => ({ attempt: patch.attempt, size: patch.batchSize })),
    ).toEqual([
      { attempt: 1, size: CHECK_ANNOTATION_BATCH_SIZE },
      { attempt: 1, size: CHECK_ANNOTATION_BATCH_SIZE },
      { attempt: 2, size: 1 },
    ]);

    // Every batch patch carried verified head, run, check name, dashboard URL, and bounded Unicode output.
    for (const patch of store.batchPatches) {
      assertBoundedUnicodeOutput(patch.output);
      expect(patch.expectedCheck).toEqual({
        id: checkId,
        headSha,
        name: AGGREGATE_CHECK_NAME,
        externalId,
        detailsUrl,
        status: 'in_progress',
      });
    }

    // Create, in_progress, and exactly one terminal completion update preserve binding and bounded payload.
    expect(store.terminalUpdateCount).toBe(1);
    const createCalls = store.calls.filter((call) => call.kind === 'create');
    expect(createCalls).toEqual([
      {
        kind: 'create',
        request: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: headSha,
          status: 'queued',
          external_id: externalId,
          details_url: detailsUrl,
        },
      },
    ]);

    const completedUpdates = store.calls.filter(
      (call): call is Extract<RecordedCall, { kind: 'update' }> =>
        call.kind === 'update' && call.request.status === 'completed',
    );
    expect(completedUpdates).toHaveLength(1);
    const terminalRequest = completedUpdates[0]!.request;
    if (terminalRequest.status !== 'completed') {
      throw new Error('expected completed update');
    }
    expect(terminalRequest.details_url).toBe(detailsUrl);
    expect(terminalRequest.conclusion).toBe('failure');
    assertBoundedUnicodeOutput(terminalRequest.output);
    expect(store.lastRemoteOutput).toEqual(terminalRequest.output);

    // Terminal lifecycle refuses any further writes.
    const finalCallCount = store.calls.length;
    await expect(resumed.complete({ ...composedOversized, annotations: [] })).rejects.toMatchObject(
      { reason: 'transition' },
    );
    expect(store.calls).toHaveLength(finalCallCount);
    expect(store.terminalUpdateCount).toBe(1);
  });

  it('halts further writes on an inconclusive readback until the uncertain middle batch is resolved', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    const store = createBatchRecordingWriter({ timeoutWithoutApplyOnGlobalBatch: 2 });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });
    await firstProcess.queue();
    await firstProcess.start();

    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'annotation batch 2 transport timeout; remote state uncertain',
    );

    expect(firstProcess.status).toBe('update_uncertain');
    expect(store.remoteAnnotations).toHaveLength(50);
    expect(store.uncertainBatchBounds).toEqual({ start: 50, end: 100 });
    expect(store.terminalUpdateCount).toBe(0);

    const callsBeforeReconcile = store.calls.length;
    const batchesBeforeReconcile = store.batchPatches.length;

    // Readback observes only 50 annotations while batch 2 (51..100) is uncertain/in-flight -> inconclusive.
    const inconclusive = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: store.uncertainBatchBounds!.end,
      readback: store.readback(),
    });

    expect(inconclusive).toMatchObject({
      outcome: 'inconclusive',
      reason: 'uncertain_batch_unconfirmed',
    });

    const haltedResult = await resumeFromReconciliation(store.writer, inconclusive, clock);
    expect(haltedResult).toBeUndefined();
    expect(store.calls).toHaveLength(callsBeforeReconcile);
    expect(store.batchPatches).toHaveLength(batchesBeforeReconcile);
    expect(store.terminalUpdateCount).toBe(0);
    expect(store.currentRecord?.status).toBe('in_progress');

    // Once the in-flight batch 2 lands and readback confirms all 100 annotations, recovery may proceed.
    store.applyLateInFlightBatch(annotations.slice(50, 100));
    const resolved = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: store.uncertainBatchBounds!.end,
      readback: store.readback(),
    });

    expect(resolved.outcome).toBe('confirmed');
    if (resolved.outcome !== 'confirmed') {
      throw new Error('expected confirmed reconciliation after resolution');
    }
    expect(resolved.pendingAnnotations).toEqual([annotations[100]]);

    const completed = await resumeFromReconciliation(store.writer, resolved, clock);
    expect(completed).toMatchObject({
      id: checkId,
      status: 'completed',
      conclusion: 'failure',
      headSha,
      externalId,
      detailsUrl,
    });
    expect(
      store.batchPatches
        .filter((patch) => patch.attempt === 2)
        .map((patch) => ({ size: patch.batchSize, items: patch.items })),
    ).toEqual([{ size: 1, items: [annotations[100]] }]);
    assertCumulativeDistinctAnnotations(store.remoteAnnotations, annotations);
    expect(store.terminalUpdateCount).toBe(1);
    assertBoundedUnicodeOutput(store.lastRemoteOutput!);
  });

  it.each<{
    readonly label: string;
    readonly expectedReason: Extract<ReconciliationResult, { outcome: 'inconclusive' }>['reason'];
    readonly tamper: (
      baseline: RemoteReadback,
      annotations: readonly CheckRunAnnotation[],
    ) => RemoteReadback;
  }>([
    {
      label: 'incomplete paginated readback',
      expectedReason: 'incomplete_readback',
      tamper: (baseline) => ({ ...baseline, complete: false }),
    },
    {
      label: 'reported annotation count mismatch',
      expectedReason: 'incomplete_readback',
      tamper: (baseline) => ({
        ...baseline,
        reportedAnnotationCount: 100,
        annotations: baseline.annotations.slice(0, 50),
      }),
    },
    {
      label: 'reordered annotations at batch boundary',
      expectedReason: 'annotation_mismatch',
      tamper: (baseline) => {
        const swapped = [...baseline.annotations];
        const left = swapped[49]!;
        swapped[49] = swapped[50]!;
        swapped[50] = left;
        return { ...baseline, annotations: swapped };
      },
    },
    {
      label: 'duplicate annotation entry in readback',
      expectedReason: 'annotation_mismatch',
      tamper: (baseline) => {
        const duplicated = [...baseline.annotations];
        duplicated[51] = duplicated[50]!;
        return { ...baseline, annotations: duplicated };
      },
    },
    {
      label: 'unexpected extra annotation beyond planned total',
      expectedReason: 'annotation_mismatch',
      tamper: (_baseline, annotations) => ({
        ..._baseline,
        reportedAnnotationCount: TOTAL_ANNOTATIONS + 1,
        annotations: [
          ...annotations,
          {
            path: 'src/unexpected.ts',
            start_line: 999,
            end_line: 999,
            annotation_level: 'notice',
            message: 'Unexpected',
          },
        ],
      }),
    },
    {
      label: 'head SHA drift on readback',
      expectedReason: 'identity_drift',
      tamper: (baseline) => ({
        ...baseline,
        record: { ...baseline.record, headSha: 'b'.repeat(40) },
      }),
    },
    {
      label: 'run binding (externalId) drift on readback',
      expectedReason: 'identity_drift',
      tamper: (baseline) => ({
        ...baseline,
        record: { ...baseline.record, externalId: 'run:other-run' },
      }),
    },
    {
      label: 'dashboard URL drift on readback',
      expectedReason: 'identity_drift',
      tamper: (baseline) => ({
        ...baseline,
        record: { ...baseline.record, detailsUrl: `${origin}/dashboard/runs/other-run` },
      }),
    },
    {
      label: 'check name drift on readback',
      expectedReason: 'identity_drift',
      tamper: (baseline) => ({
        ...baseline,
        record: { ...baseline.record, name: 'Other Check' },
      }),
    },
    {
      label: 'unexpected queued status on readback',
      expectedReason: 'unexpected_status',
      tamper: (baseline) => ({
        ...baseline,
        record: { ...baseline.record, status: 'queued' },
      }),
    },
    {
      label: 'completed check with unexpected conclusion on readback',
      expectedReason: 'unexpected_terminal_state',
      tamper: (baseline, annotations) => ({
        ...baseline,
        reportedAnnotationCount: annotations.length,
        annotations,
        record: { ...baseline.record, status: 'completed', conclusion: 'success' },
      }),
    },
  ])(
    'halts further writes when readback is inconclusive due to $label',
    async ({ expectedReason, tamper }) => {
      const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
      const store = createBatchRecordingWriter({ loseAckOnGlobalBatch: 2 });
      const clock = createDeterministicClock();

      const firstProcess = createAggregateCheckLifecycle(store.writer, {
        runId,
        headSha,
        dashboardOrigin: origin,
        now: clock,
      });
      await firstProcess.queue();
      await firstProcess.start();
      await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
        'annotation batch 2 acknowledgement lost after remote acceptance',
      );

      const callsBeforeReconcile = store.calls.length;
      const batchesBeforeReconcile = store.batchPatches.length;

      const reconciliation = reconcileAnnotationRestart({
        checkRunId: checkId,
        runId,
        headSha,
        dashboardOrigin: origin,
        expectedConclusion: 'failure',
        expectedAnnotations: annotations,
        uncertainBatchEnd: store.uncertainBatchBounds!.end,
        readback: tamper(store.readback(), annotations),
      });

      expect(reconciliation).toMatchObject({
        outcome: 'inconclusive',
        reason: expectedReason,
      });

      const result = await resumeFromReconciliation(store.writer, reconciliation, clock);
      expect(result).toBeUndefined();
      expect(store.calls).toHaveLength(callsBeforeReconcile);
      expect(store.batchPatches).toHaveLength(batchesBeforeReconcile);
      expect(store.terminalUpdateCount).toBe(0);
    },
  );

  it('reconstructs across the first batch boundary (50 confirmed) and sends the 51-item remainder as [50, 1]', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    const store = createBatchRecordingWriter({ loseAckOnGlobalBatch: 1 });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });
    await firstProcess.queue();
    await firstProcess.start();

    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'annotation batch 1 acknowledgement lost after remote acceptance',
    );

    expect(firstProcess.status).toBe('update_uncertain');
    expect(store.uncertainBatchBounds).toEqual({ start: 0, end: 50 });

    const reconciliation = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: 50,
      readback: store.readback(),
    });

    expect(reconciliation.outcome).toBe('confirmed');
    if (reconciliation.outcome !== 'confirmed') {
      throw new Error('expected confirmed reconciliation at batch 1 boundary');
    }
    expect(reconciliation.confirmedCount).toBe(50);
    expect(reconciliation.pendingAnnotations).toHaveLength(51);
    expect(
      batchCheckAnnotations(reconciliation.pendingAnnotations).map((batch) => batch.length),
    ).toEqual([50, 1]);

    const completed = await resumeFromReconciliation(store.writer, reconciliation, clock);
    expect(completed).toMatchObject({
      id: checkId,
      status: 'completed',
      conclusion: 'failure',
      headSha,
      externalId,
      detailsUrl,
    });

    assertCumulativeDistinctAnnotations(store.remoteAnnotations, annotations);
    expect(
      store.batchPatches.map((patch) => ({ attempt: patch.attempt, size: patch.batchSize })),
    ).toEqual([
      { attempt: 1, size: 50 },
      { attempt: 2, size: 50 },
      { attempt: 2, size: 1 },
    ]);
    for (const patch of store.batchPatches) {
      assertBoundedUnicodeOutput(patch.output);
    }
    expect(store.terminalUpdateCount).toBe(1);
    assertBoundedUnicodeOutput(store.lastRemoteOutput!);
  });

  it('skips appendAnnotations when all 101 annotations are already confirmed and completes once', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    const store = createBatchRecordingWriter({ loseAckOnGlobalBatch: 3 });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });
    await firstProcess.queue();
    await firstProcess.start();

    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'annotation batch 3 acknowledgement lost after remote acceptance',
    );

    expect(firstProcess.status).toBe('update_uncertain');
    expect(store.uncertainBatchBounds).toEqual({ start: 100, end: 101 });
    expect(store.terminalUpdateCount).toBe(0);

    const reconciliation = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: 101,
      readback: store.readback(),
    });

    expect(reconciliation.outcome).toBe('confirmed');
    if (reconciliation.outcome !== 'confirmed') {
      throw new Error('expected confirmed reconciliation after batch 3');
    }
    expect(reconciliation.confirmedCount).toBe(101);
    expect(reconciliation.pendingAnnotations).toEqual([]);

    const appendCallsBeforeResume = store.calls.filter(
      (call) => call.kind === 'appendAnnotations',
    ).length;

    const completed = await resumeFromReconciliation(store.writer, reconciliation, clock);
    expect(completed).toMatchObject({
      id: checkId,
      status: 'completed',
      conclusion: 'failure',
      headSha,
      externalId,
      detailsUrl,
    });

    // No extra appendAnnotations call when pending remainder is empty.
    const appendCallsAfterResume = store.calls.filter(
      (call) => call.kind === 'appendAnnotations',
    ).length;
    expect(appendCallsAfterResume).toBe(appendCallsBeforeResume);
    assertCumulativeDistinctAnnotations(store.remoteAnnotations, annotations);
    expect(store.terminalUpdateCount).toBe(1);
    assertBoundedUnicodeOutput(store.lastRemoteOutput!);
  });

  it('keeps an already-completed check terminal after a lost terminal acknowledgement with zero duplicate writes', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    const store = createBatchRecordingWriter({ loseAckOnTerminalUpdate: true });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });
    await firstProcess.queue();
    await firstProcess.start();

    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'terminal completion acknowledgement lost after remote acceptance',
    );

    expect(firstProcess.status).toBe('update_uncertain');
    expect(store.terminalUpdateCount).toBe(1);

    const reconciliation = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: TOTAL_ANNOTATIONS,
      readback: store.readback(),
    });

    expect(reconciliation).toEqual({
      outcome: 'already_completed',
      existing: { id: checkId, status: 'completed' },
      confirmedCount: TOTAL_ANNOTATIONS,
      pendingAnnotations: [],
    });
    if (reconciliation.outcome !== 'already_completed') {
      throw new Error('expected already_completed reconciliation');
    }

    const callsBeforeResume = store.calls.length;
    const resumed = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: reconciliation.existing,
      now: clock,
    });

    expect(resumed.status).toBe('completed');
    await expect(resumed.queue()).rejects.toMatchObject({ reason: 'transition' });
    await expect(resumed.start()).rejects.toMatchObject({ reason: 'transition' });
    await expect(resumed.complete({ ...composedOversized, annotations: [] })).rejects.toMatchObject(
      { reason: 'transition' },
    );

    expect(store.calls).toHaveLength(callsBeforeResume);
    expect(store.terminalUpdateCount).toBe(1);
    assertCumulativeDistinctAnnotations(store.remoteAnnotations, annotations);
  });

  it('refuses mismatched run or head binding and post-reconciliation drift with zero extra writes', async () => {
    const annotations = makeAnnotations(TOTAL_ANNOTATIONS);
    const store = createBatchRecordingWriter({ loseAckOnGlobalBatch: 2 });
    const clock = createDeterministicClock();

    const firstProcess = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: clock,
    });
    await firstProcess.queue();
    await firstProcess.start();
    await expect(firstProcess.complete({ ...composedOversized, annotations })).rejects.toThrow(
      'annotation batch 2 acknowledgement lost after remote acceptance',
    );

    const reconciliation = reconcileAnnotationRestart({
      checkRunId: checkId,
      runId,
      headSha,
      dashboardOrigin: origin,
      expectedConclusion: 'failure',
      expectedAnnotations: annotations,
      uncertainBatchEnd: 100,
      readback: store.readback(),
    });
    if (reconciliation.outcome !== 'confirmed') {
      throw new Error('expected confirmed reconciliation');
    }

    const resumed = createAggregateCheckLifecycle(store.writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing: reconciliation.existing,
      now: clock,
    });

    // Authorization / run-head binding checks happen before any I/O.
    const callsBeforeRejectedBindings = store.calls.length;
    await expect(
      resumed.complete({
        ...composedOversized,
        runId: 'different-run-id',
        annotations: reconciliation.pendingAnnotations,
      }),
    ).rejects.toBeInstanceOf(CheckRunLifecycleError);
    await expect(
      resumed.complete({
        ...composedOversized,
        check: { ...composedOversized.check, head_sha: 'c'.repeat(40) },
        annotations: reconciliation.pendingAnnotations,
      }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(store.calls).toHaveLength(callsBeforeRejectedBindings);
    expect(resumed.status).toBe('in_progress');

    // Drift observed during resumed preflight get aborts before appendAnnotations or terminal update.
    store.tamperNextGet((record) => ({ ...record, headSha: 'd'.repeat(40) }));
    await expect(
      resumed.complete({
        ...composedOversized,
        annotations: reconciliation.pendingAnnotations,
      }),
    ).rejects.toMatchObject({ reason: 'response' });
    expect(resumed.status).toBe('in_progress');
    expect(store.remoteAnnotations).toHaveLength(100);
    expect(store.terminalUpdateCount).toBe(0);

    // Cancellation before append starts sends zero writes and leaves the lifecycle cleanly resumable.
    const controller = new AbortController();
    store.hookNextGet(() => {
      controller.abort(new Error('cancelled before remainder append'));
    });
    await expect(
      resumed.complete(
        {
          ...composedOversized,
          annotations: reconciliation.pendingAnnotations,
        },
        controller.signal,
      ),
    ).rejects.toThrow('cancelled before remainder append');
    expect(resumed.status).toBe('in_progress');
    expect(store.remoteAnnotations).toHaveLength(100);
    expect(store.terminalUpdateCount).toBe(0);

    // Drift between preflight get and appendAnnotations is caught by expectedCheck continuity.
    store.driftNextAppend({ detailsUrl: 'https://evil.example.test/dashboard/runs/other' });
    await expect(
      resumed.complete({
        ...composedOversized,
        annotations: reconciliation.pendingAnnotations,
      }),
    ).rejects.toThrow('preflight continuity mismatch before annotation batch');
    expect(resumed.status).toBe('update_uncertain');
    expect(store.remoteAnnotations).toHaveLength(100);
    expect(store.terminalUpdateCount).toBe(0);
  });
});
