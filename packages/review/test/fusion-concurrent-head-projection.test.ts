import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { FusionMemberRecord } from '@ctr/core';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';
import type { FusionRubricInput, FusionTurnRequest } from '../src/fusion-rubric-runner.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

interface ManifestFixture {
  key: string;
  rubricRef: { key: string; version: string };
  [field: string]: unknown;
}

const loadManifest = (key: string, rubricVersion: string): ManifestFixture => {
  const raw = JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  ) as ManifestFixture;
  return {
    ...raw,
    rubricRef: { ...raw.rubricRef, version: rubricVersion },
  };
};

interface RunConfig {
  label: string;
  headSha: string;
  sharedContext: string;
  roster: readonly { key: string; rubricVersion: string }[];
}

const buildInput = (config: RunConfig): FusionRubricInput => {
  const manifests = config.roster.map(({ key, rubricVersion }) => loadManifest(key, rubricVersion));
  return {
    manifests,
    mandatory: [],
    risk: 'low',
    sharedContext: config.sharedContext,
    rubrics: manifests.map((manifest) => ({
      agentKey: manifest.key,
      ref: { ...manifest.rubricRef },
      text: `Synthetic rubric (${config.label}) for ${manifest.key}@${manifest.rubricRef.version}`,
    })),
  };
};

const makeFinding = (agentId: string, headSha: string, runLabel: string, index: number) => ({
  id: `${runLabel}-${agentId}-finding-${index}`,
  fingerprint: `${runLabel}-${agentId}-fingerprint-${index}`,
  agentId,
  title: `${runLabel} ${agentId} finding ${index}`,
  body: `Synthetic evidence for ${runLabel} on ${headSha.slice(0, 8)}.`,
  severity: 'medium' as const,
  evidenceLevel: 'static_tool' as const,
  confidence: 0.9,
  file: `src/${runLabel}/${agentId}.ts`,
  line: index + 1,
  status: 'open' as const,
  headSha,
});

const runA: RunConfig = {
  label: 'run-a',
  headSha: '1'.repeat(40),
  sharedContext: 'synthetic diff payload for run-a',
  roster: [
    { key: 'clean-code', rubricVersion: '1.1.0' },
    { key: 'test-pilot', rubricVersion: '1.2.0' },
    { key: 'api-shield', rubricVersion: '1.3.0' },
  ],
};

const runB: RunConfig = {
  label: 'run-b',
  headSha: '2'.repeat(40),
  sharedContext: 'synthetic diff payload for run-b',
  roster: [
    { key: 'test-pilot', rubricVersion: '2.2.0' },
    { key: 'doc-smith', rubricVersion: '2.1.0' },
    { key: 'perf-lens', rubricVersion: '2.3.0' },
  ],
};

const responseA = () => ({
  results: [
    { agentId: 'api-shield', status: 'success' as const },
    { agentId: 'clean-code', status: 'success' as const },
    { agentId: 'test-pilot', status: 'success' as const },
  ],
  findings: [
    { owner: 'clean-code', finding: makeFinding('clean-code', runA.headSha, 'run-a', 1) },
    { owner: 'test-pilot', finding: makeFinding('test-pilot', runA.headSha, 'run-a', 1) },
    { owner: 'test-pilot', finding: makeFinding('test-pilot', runA.headSha, 'run-a', 2) },
  ],
});

const responseB = () => ({
  results: [
    { agentId: 'perf-lens', status: 'success' as const },
    { agentId: 'doc-smith', status: 'success' as const },
    { agentId: 'test-pilot', status: 'success' as const },
  ],
  findings: [
    { owner: 'test-pilot', finding: makeFinding('test-pilot', runB.headSha, 'run-b', 1) },
    { owner: 'doc-smith', finding: makeFinding('doc-smith', runB.headSha, 'run-b', 1) },
    { owner: 'perf-lens', finding: makeFinding('perf-lens', runB.headSha, 'run-b', 1) },
    { owner: 'perf-lens', finding: makeFinding('perf-lens', runB.headSha, 'run-b', 2) },
  ],
});

const expectedSummary = (records: FusionMemberRecord[]) =>
  records.map(({ agentId, status, count }) => ({ agentId, status, count }));

const expectRequestIsolated = (request: FusionTurnRequest, config: RunConfig, other: RunConfig) => {
  expect(request.sharedContext).toBe(config.sharedContext);
  expect(request.sharedContext).not.toContain(other.label);
  expect(request.sections.map(({ agentKey }) => agentKey)).toEqual(
    config.roster.map(({ key }) => key),
  );
  expect(request.sections.map(({ rubricRef }) => rubricRef.version)).toEqual(
    config.roster.map(({ rubricVersion }) => rubricVersion),
  );
  for (const [index, section] of request.sections.entries()) {
    const member = config.roster[index]!;
    expect(section.rubricRef).toEqual({
      key: `${member.key}-review-rubric`,
      version: member.rubricVersion,
    });
    expect(section.rubric).toContain(config.label);
    expect(section.rubric).toContain(`${member.key}@${member.rubricVersion}`);
    expect(section.rubric).not.toContain(other.label);
    expect(section.instruction).toContain(member.key);
  }
};

describe('concurrent fusion turn projection with distinct heads and rosters', () => {
  it('isolates overlapping rosters, rubric versions, contexts, and findings when the second call settles first', async () => {
    const controlA = await runFusionTurnProjection(buildInput(runA), runA.headSha, async () =>
      responseA(),
    );
    const controlB = await runFusionTurnProjection(buildInput(runB), runB.headSha, async () =>
      responseB(),
    );

    const gateA = deferred<unknown>();
    const gateB = deferred<unknown>();
    const startedA = deferred<void>();
    const startedB = deferred<void>();
    const capturedRequests: Partial<Record<'A' | 'B', FusionTurnRequest>> = {};
    const settledOrder: string[] = [];

    const turnA = vi.fn(async (request: FusionTurnRequest) => {
      capturedRequests.A = request;
      startedA.resolve();
      return gateA.promise;
    });
    const turnB = vi.fn(async (request: FusionTurnRequest) => {
      capturedRequests.B = request;
      startedB.resolve();
      return gateB.promise;
    });

    const promiseA = runFusionTurnProjection(buildInput(runA), runA.headSha, turnA).then(
      (result) => {
        settledOrder.push('A');
        return result;
      },
    );
    const promiseB = runFusionTurnProjection(buildInput(runB), runB.headSha, turnB).then(
      (result) => {
        settledOrder.push('B');
        return result;
      },
    );

    await Promise.all([startedA.promise, startedB.promise]);
    expect(turnA).toHaveBeenCalledOnce();
    expect(turnB).toHaveBeenCalledOnce();

    expectRequestIsolated(capturedRequests.A!, runA, runB);
    expectRequestIsolated(capturedRequests.B!, runB, runA);

    gateB.resolve(responseB());
    const resultB = await promiseB;
    expect(settledOrder).toEqual(['B']);

    gateA.resolve(responseA());
    const resultA = await promiseA;
    expect(settledOrder).toEqual(['B', 'A']);

    expect(resultA).toEqual(controlA);
    expect(resultB).toEqual(controlB);
    expect(expectedSummary(resultA)).toEqual([
      { agentId: 'clean-code', status: 'success', count: 1 },
      { agentId: 'test-pilot', status: 'success', count: 2 },
      { agentId: 'api-shield', status: 'success', count: 0 },
    ]);
    expect(expectedSummary(resultB)).toEqual([
      { agentId: 'test-pilot', status: 'success', count: 1 },
      { agentId: 'doc-smith', status: 'success', count: 1 },
      { agentId: 'perf-lens', status: 'success', count: 2 },
    ]);

    const sharedInA = resultA.find(({ agentId }) => agentId === 'test-pilot')!;
    const sharedInB = resultB.find(({ agentId }) => agentId === 'test-pilot')!;
    expect(sharedInA.findings.every((item) => item.headSha === runA.headSha)).toBe(true);
    expect(sharedInB.findings.every((item) => item.headSha === runB.headSha)).toBe(true);
    expect(sharedInA.count).not.toBe(sharedInB.count);
  });

  it('rejects a stale sibling response delivered to the other run without affecting the healthy sibling', async () => {
    const controlB = await runFusionTurnProjection(buildInput(runB), runB.headSha, async () =>
      responseB(),
    );

    const gateA = deferred<unknown>();
    const gateB = deferred<unknown>();
    const startedA = deferred<void>();
    const startedB = deferred<void>();

    const turnA = vi.fn(async () => {
      startedA.resolve();
      return gateA.promise;
    });
    const turnB = vi.fn(async () => {
      startedB.resolve();
      return gateB.promise;
    });

    const promiseA = runFusionTurnProjection(buildInput(runA), runA.headSha, turnA);
    const promiseB = runFusionTurnProjection(buildInput(runB), runB.headSha, turnB);

    await Promise.all([startedA.promise, startedB.promise]);

    gateB.resolve(responseB());
    const resultB = await promiseB;

    // Accidentally deliver run B's response payload to run A.
    gateA.resolve(responseB());
    await expect(promiseA).rejects.toThrow();

    expect(turnA).toHaveBeenCalledOnce();
    expect(turnB).toHaveBeenCalledOnce();
    expect(resultB).toEqual(controlB);
  });

  it('rejects an overlapping member finding carrying the sibling run stale head without retrying', async () => {
    const controlB = await runFusionTurnProjection(buildInput(runB), runB.headSha, async () =>
      responseB(),
    );

    const gateA = deferred<unknown>();
    const gateB = deferred<unknown>();
    const startedA = deferred<void>();
    const startedB = deferred<void>();

    const turnA = vi.fn(async () => {
      startedA.resolve();
      return gateA.promise;
    });
    const turnB = vi.fn(async () => {
      startedB.resolve();
      return gateB.promise;
    });

    const promiseA = runFusionTurnProjection(buildInput(runA), runA.headSha, turnA);
    const promiseB = runFusionTurnProjection(buildInput(runB), runB.headSha, turnB);

    await Promise.all([startedA.promise, startedB.promise]);

    gateB.resolve(responseB());
    const resultB = await promiseB;

    // All agent IDs match run A, but the overlapping test-pilot finding carries run B's head SHA.
    gateA.resolve({
      results: responseA().results,
      findings: [
        { owner: 'test-pilot', finding: makeFinding('test-pilot', runB.headSha, 'run-b', 1) },
      ],
    });
    await expect(promiseA).rejects.toThrow('Finding head does not match');

    expect(turnA).toHaveBeenCalledOnce();
    expect(turnB).toHaveBeenCalledOnce();
    expect(resultB).toEqual(controlB);
  });

  it('preserves a failed member alongside a missing member while the concurrent sibling succeeds', async () => {
    const partialResponseA = () => ({
      results: [
        { agentId: 'clean-code', status: 'success' as const },
        { agentId: 'test-pilot', status: 'failed' as const },
      ],
      findings: [
        { owner: 'clean-code', finding: makeFinding('clean-code', runA.headSha, 'run-a', 1) },
      ],
    });
    const controlA = await runFusionTurnProjection(buildInput(runA), runA.headSha, async () =>
      partialResponseA(),
    );
    const controlB = await runFusionTurnProjection(buildInput(runB), runB.headSha, async () =>
      responseB(),
    );

    const gateA = deferred<unknown>();
    const gateB = deferred<unknown>();
    const startedA = deferred<void>();
    const startedB = deferred<void>();
    const settledOrder: string[] = [];

    const promiseA = runFusionTurnProjection(buildInput(runA), runA.headSha, async () => {
      startedA.resolve();
      return gateA.promise;
    }).then((result) => {
      settledOrder.push('A');
      return result;
    });
    const promiseB = runFusionTurnProjection(buildInput(runB), runB.headSha, async () => {
      startedB.resolve();
      return gateB.promise;
    }).then((result) => {
      settledOrder.push('B');
      return result;
    });

    await Promise.all([startedA.promise, startedB.promise]);

    gateB.resolve(responseB());
    const resultB = await promiseB;
    gateA.resolve(partialResponseA());
    const resultA = await promiseA;

    expect(settledOrder).toEqual(['B', 'A']);
    expect(resultA).toEqual(controlA);
    expect(resultB).toEqual(controlB);
    expect(expectedSummary(resultA)).toEqual([
      { agentId: 'clean-code', status: 'success', count: 1 },
      { agentId: 'test-pilot', status: 'failed', count: 0 },
      { agentId: 'api-shield', status: 'missing', count: 0 },
    ]);
    expect(resultA[1]!.findings).toEqual([]);
    expect(resultA[2]!.findings).toEqual([]);
  });

  it('cancels one concurrent call while its sibling completes with results matching its isolated control', async () => {
    const controlB = await runFusionTurnProjection(buildInput(runB), runB.headSha, async () =>
      responseB(),
    );

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const gateA = deferred<unknown>();
    const gateB = deferred<unknown>();
    const startedA = deferred<void>();
    const startedB = deferred<void>();
    let signalBAtResolve: boolean | undefined;

    const turnA = vi.fn(async () => {
      startedA.resolve();
      return gateA.promise;
    });
    const turnB = vi.fn(async (_request: FusionTurnRequest, signal?: AbortSignal) => {
      startedB.resolve();
      const result = await gateB.promise;
      signalBAtResolve = signal?.aborted;
      return result;
    });

    const promiseA = runFusionTurnProjection(
      buildInput(runA),
      runA.headSha,
      turnA,
      controllerA.signal,
    );
    const promiseB = runFusionTurnProjection(
      buildInput(runB),
      runB.headSha,
      turnB,
      controllerB.signal,
    );

    await Promise.all([startedA.promise, startedB.promise]);

    controllerA.abort(new Error('run-a cancelled'));

    gateB.resolve(responseB());
    const resultB = await promiseB;

    gateA.resolve(responseA());
    await expect(promiseA).rejects.toThrow('run-a cancelled');

    expect(signalBAtResolve).toBe(false);
    expect(turnA).toHaveBeenCalledOnce();
    expect(turnB).toHaveBeenCalledOnce();
    expect(resultB).toEqual(controlB);
    expect(expectedSummary(resultB)).toEqual(expectedSummary(controlB));
  });
});
