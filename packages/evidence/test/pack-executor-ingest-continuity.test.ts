import { describe, expect, it, vi } from 'vitest';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackExecution,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type ExecuteResult = Awaited<ReturnType<ToolPackPorts['execute']>>;

interface RecordedIngest {
  readonly input: IngestInput;
  readonly bytes: Uint8Array;
  readonly signal: AbortSignal | undefined;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function extractBytes(input: IngestInput): Uint8Array {
  return input.report ? input.report.bytes : input.sarif;
}

function makeSink(label: string) {
  const calls: RecordedIngest[] = [];
  const receivers: unknown[] = [];
  const ingest: EvidenceRuntime['ingest'] = async function (
    this: unknown,
    input: IngestInput,
    signal?: AbortSignal,
  ) {
    receivers.push(this);
    calls.push({ input, bytes: extractBytes(input), signal });
    return { sink: label } as never;
  };
  return {
    label,
    calls,
    receivers,
    ingest,
  };
}

function makeSarifBytes(toolName: string, version: string, message: string): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolName, version } },
          results: [{ ruleId: 'rule-1', message: { text: message } }],
        },
      ],
    }),
  );
}

function makeJunitBytes(suiteName: string, file: string, line: number): Uint8Array {
  return Buffer.from(
    `<testsuite name="${suiteName}"><testcase name="check" file="${file}" line="${line}"/></testsuite>`,
  );
}

function makeRequest(overrides: {
  toolId: string;
  version: string;
  normalizer: 'sarif' | 'junit';
  configurationRef: string;
  artifactId: string;
  snapshotId: string;
  headSha: string;
  contentHash: string;
  changedFiles?: ToolPackRequest['changedFiles'];
}): ToolPackRequest {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const reviewRunId = '22222222-2222-2222-2222-222222222222';
  return {
    pack: {
      schemaVersion: 1,
      tools: {
        [overrides.toolId]: {
          version: overrides.version,
          normalizer: overrides.normalizer,
        },
      },
    },
    toolId: overrides.toolId,
    version: overrides.version,
    configurationRef: overrides.configurationRef,
    binding: {
      tenantId,
      reviewRunId,
      artifactId: overrides.artifactId,
      headSha: overrides.headSha,
    },
    snapshot: {
      tenantId,
      reviewRunId,
      headSha: overrides.headSha,
      snapshotId: overrides.snapshotId,
      contentHash: overrides.contentHash,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: overrides.changedFiles ?? [{ path: 'src/a.ts', lines: [{ start: 1, end: 3 }] }],
  };
}

describe('tool pack executor and ingest callback continuity', () => {
  it('keeps concurrent SARIF invocations bound to the sink selected before execution', async () => {
    const firstGate = createDeferred<ExecuteResult>();
    const secondGate = createDeferred<ExecuteResult>();
    const firstSink = makeSink('sink-a');
    const secondSink = makeSink('sink-b');
    const thirdSink = makeSink('sink-c');
    const executeReceivers: unknown[] = [];
    const executeCalls: ToolPackExecution[] = [];

    const ports: ToolPackPorts = {
      async execute(this: unknown, input: ToolPackExecution) {
        executeReceivers.push(this);
        executeCalls.push(input);
        return executeCalls.length === 1 ? firstGate.promise : secondGate.promise;
      },
      ingest: firstSink.ingest,
    };

    const firstRequest = makeRequest({
      toolId: 'alpha-scan',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-alpha',
      artifactId: '33333333-3333-3333-3333-333333333331',
      snapshotId: '44444444-4444-4444-4444-444444444441',
      headSha: 'a'.repeat(40),
      contentHash: '1'.repeat(64),
    });
    const secondRequest = makeRequest({
      toolId: 'beta-scan',
      version: '2.0.1',
      normalizer: 'sarif',
      configurationRef: 'config-beta',
      artifactId: '33333333-3333-3333-3333-333333333332',
      snapshotId: '44444444-4444-4444-4444-444444444442',
      headSha: 'b'.repeat(40),
      contentHash: '2'.repeat(64),
    });

    const firstRun = runToolPackReport(firstRequest, ports);

    // Swap ingestion callback while the first invocation is paused inside execute.
    ports.ingest = secondSink.ingest;
    const secondRun = runToolPackReport(secondRequest, ports);

    // Swap again while both invocations are still active.
    ports.ingest = thirdSink.ingest;

    const firstBytes = makeSarifBytes('alpha-scan', '1.2.3', 'first finding');
    const secondBytes = makeSarifBytes('beta-scan', '2.0.1', 'second finding');

    // Resolve out of order to confirm routing does not depend on completion order.
    secondGate.resolve({ status: 'succeeded', report: secondBytes });
    firstGate.resolve({ status: 'succeeded', report: firstBytes });

    const [firstResult, secondResult] = await Promise.all([firstRun, secondRun]);

    expect(executeReceivers).toEqual([ports, ports]);
    expect(firstSink.receivers).toEqual([ports]);
    expect(secondSink.receivers).toEqual([ports]);
    expect(thirdSink.calls).toHaveLength(0);

    expect(firstResult.evidence).toEqual({ sink: 'sink-a' });
    expect(secondResult.evidence).toEqual({ sink: 'sink-b' });

    expect(firstSink.calls).toHaveLength(1);
    expect(firstSink.calls[0]!.input.toolPack).toEqual(firstResult.receipt);
    expect(firstSink.calls[0]!.input.binding).toEqual(firstRequest.binding);
    expect(firstSink.calls[0]!.input.provenance).toEqual({
      toolName: 'alpha-scan',
      toolVersion: '1.2.3',
      tier: 0,
    });
    expect(Buffer.from(firstSink.calls[0]!.bytes)).toEqual(Buffer.from(firstBytes));

    expect(secondSink.calls).toHaveLength(1);
    expect(secondSink.calls[0]!.input.toolPack).toEqual(secondResult.receipt);
    expect(secondSink.calls[0]!.input.binding).toEqual(secondRequest.binding);
    expect(secondSink.calls[0]!.input.provenance).toEqual({
      toolName: 'beta-scan',
      toolVersion: '2.0.1',
      tier: 0,
    });
    expect(Buffer.from(secondSink.calls[0]!.bytes)).toEqual(Buffer.from(secondBytes));

    // A subsequent invocation uses the newly configured callbacks.
    const nextBytes = makeSarifBytes('alpha-scan', '1.2.3', 'third finding');
    ports.execute = vi.fn(async () => ({ status: 'succeeded' as const, report: nextBytes }));
    const thirdResult = await runToolPackReport(firstRequest, ports);

    expect(thirdResult.evidence).toEqual({ sink: 'sink-c' });
    expect(thirdSink.receivers).toEqual([ports]);
    expect(thirdSink.calls).toHaveLength(1);
    expect(thirdSink.calls[0]!.input.toolPack).toEqual(thirdResult.receipt);
    expect(Buffer.from(thirdSink.calls[0]!.bytes)).toEqual(Buffer.from(nextBytes));
    expect(firstSink.calls).toHaveLength(1);
    expect(secondSink.calls).toHaveLength(1);
  });

  it('keeps concurrent changed-line JUnit invocations bound to their original sink and receiver', async () => {
    const firstGate = createDeferred<ExecuteResult>();
    const secondGate = createDeferred<ExecuteResult>();
    const firstSink = makeSink('junit-sink-a');
    const secondSink = makeSink('junit-sink-b');
    const replacementSink = makeSink('junit-sink-replacement');
    const executeReceivers: unknown[] = [];
    let callIndex = 0;

    const ports: ToolPackPorts = {
      async execute(this: unknown) {
        executeReceivers.push(this);
        callIndex += 1;
        return callIndex === 1 ? firstGate.promise : secondGate.promise;
      },
      ingest: firstSink.ingest,
    };

    const firstRequest = makeRequest({
      toolId: 'junit-one',
      version: '1.0.0',
      normalizer: 'junit',
      configurationRef: 'junit-cfg-1',
      artifactId: '55555555-5555-5555-5555-555555555551',
      snapshotId: '66666666-6666-6666-6666-666666666661',
      headSha: 'c'.repeat(40),
      contentHash: '3'.repeat(64),
      changedFiles: [{ path: 'src/one.ts', lines: [{ start: 4, end: 6 }] }],
    });
    const secondRequest = makeRequest({
      toolId: 'junit-two',
      version: '3.4.5',
      normalizer: 'junit',
      configurationRef: 'junit-cfg-2',
      artifactId: '55555555-5555-5555-5555-555555555552',
      snapshotId: '66666666-6666-6666-6666-666666666662',
      headSha: 'd'.repeat(40),
      contentHash: '4'.repeat(64),
      changedFiles: [{ path: 'src/two.ts', lines: [{ start: 10, end: 12 }] }],
    });

    const firstRun = runToolPackReport(firstRequest, ports);
    ports.ingest = secondSink.ingest;
    const secondRun = runToolPackReport(secondRequest, ports);
    ports.ingest = replacementSink.ingest;

    const firstBytes = makeJunitBytes('suite-one', 'src/one.ts', 4);
    const secondBytes = makeJunitBytes('suite-two', 'src/two.ts', 10);

    firstGate.resolve({ status: 'succeeded', report: firstBytes, repositoryRoot: '/repo-one' });
    secondGate.resolve({ status: 'succeeded', report: secondBytes, repositoryRoot: '/repo-two' });

    const [firstResult, secondResult] = await Promise.all([firstRun, secondRun]);

    expect(executeReceivers).toEqual([ports, ports]);
    expect(firstSink.receivers).toEqual([ports]);
    expect(secondSink.receivers).toEqual([ports]);
    expect(replacementSink.calls).toHaveLength(0);

    expect(firstResult.evidence).toEqual({ sink: 'junit-sink-a' });
    expect(secondResult.evidence).toEqual({ sink: 'junit-sink-b' });

    expect(firstSink.calls).toHaveLength(1);
    expect(firstSink.calls[0]!.input.report).toMatchObject({
      kind: 'junit',
      changedFiles: [{ path: 'src/one.ts', lines: [{ start: 4, end: 6 }] }],
      options: { repositoryRoot: '/repo-one' },
    });
    expect(firstSink.calls[0]!.input.toolPack).toEqual(firstResult.receipt);
    expect(firstSink.calls[0]!.input.provenance).toEqual({
      toolName: 'junit-one',
      toolVersion: '1.0.0',
      tier: 0,
    });
    expect(Buffer.from(firstSink.calls[0]!.bytes)).toEqual(Buffer.from(firstBytes));

    expect(secondSink.calls).toHaveLength(1);
    expect(secondSink.calls[0]!.input.report).toMatchObject({
      kind: 'junit',
      changedFiles: [{ path: 'src/two.ts', lines: [{ start: 10, end: 12 }] }],
      options: { repositoryRoot: '/repo-two' },
    });
    expect(secondSink.calls[0]!.input.toolPack).toEqual(secondResult.receipt);
    expect(secondSink.calls[0]!.input.provenance).toEqual({
      toolName: 'junit-two',
      toolVersion: '3.4.5',
      tier: 0,
    });
    expect(Buffer.from(secondSink.calls[0]!.bytes)).toEqual(Buffer.from(secondBytes));
  });

  it('does not call either original or swapped sink when execution fails', async () => {
    const gate = createDeferred<ExecuteResult>();
    const originalSink = makeSink('original');
    const swappedSink = makeSink('swapped');
    const ports: ToolPackPorts = {
      execute: () => gate.promise,
      ingest: originalSink.ingest,
    };
    const request = makeRequest({
      toolId: 'alpha-scan',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-alpha',
      artifactId: '77777777-7777-7777-7777-777777777771',
      snapshotId: '88888888-8888-8888-8888-888888888881',
      headSha: 'e'.repeat(40),
      contentHash: '5'.repeat(64),
    });

    const pending = runToolPackReport(request, ports);
    ports.ingest = swappedSink.ingest;
    gate.resolve({ status: 'failed' });

    await expect(pending).rejects.toMatchObject({
      name: 'ToolPackRunnerError',
      reason: 'execution_failed',
    });
    expect(originalSink.calls).toHaveLength(0);
    expect(swappedSink.calls).toHaveLength(0);
  });

  it('does not call either original or swapped sink when cancelled before ingestion', async () => {
    const gate = createDeferred<ExecuteResult>();
    const originalSink = makeSink('original');
    const swappedSink = makeSink('swapped');
    const controller = new AbortController();
    const ports: ToolPackPorts = {
      execute: () => gate.promise,
      ingest: originalSink.ingest,
    };
    const request = makeRequest({
      toolId: 'alpha-scan',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-alpha',
      artifactId: '77777777-7777-7777-7777-777777777772',
      snapshotId: '88888888-8888-8888-8888-888888888882',
      headSha: 'f'.repeat(40),
      contentHash: '6'.repeat(64),
    });

    const pending = runToolPackReport(request, ports, controller.signal);
    ports.ingest = swappedSink.ingest;
    controller.abort();
    gate.resolve({
      status: 'succeeded',
      report: makeSarifBytes('alpha-scan', '1.2.3', 'late report'),
    });

    await expect(pending).rejects.toBeInstanceOf(ToolPackRunnerError);
    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(originalSink.calls).toHaveLength(0);
    expect(swappedSink.calls).toHaveLength(0);
  });
});
