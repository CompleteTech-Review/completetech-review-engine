import { describe, expect, it, vi } from 'vitest';
import {
  assembleCurrentTestpilotLinks,
  type TestpilotCheckLinkReader,
} from '../src/current-testpilot-links.js';
import type {
  TestpilotCurrentHeadReader,
  TestpilotPullRequestBinding,
} from '../src/testpilot-current-head.js';
import type { TestpilotSources } from '../src/testpilot-head-evidence.js';

const bindingA: TestpilotPullRequestBinding = {
  installationId: 1,
  repositoryId: 2,
  repository: 'org/repo',
  pullRequestNumber: 3,
  head: 'a'.repeat(40),
};
const bindingB: TestpilotPullRequestBinding = {
  installationId: 1,
  repositoryId: 2,
  repository: 'org/repo',
  pullRequestNumber: 4,
  head: 'b'.repeat(40),
};
const changedFiles = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSources(
  binding: TestpilotPullRequestBinding,
  testIds: readonly string[],
): TestpilotSources {
  const { installationId, repositoryId, head: headSha } = binding;
  const baseRun = { name: 'unit', headSha, status: 'completed' as const };
  const lcov = ['SF:src/app.ts', 'DA:1,1', 'DA:2,1', 'end_of_record'].join('\n');
  return {
    checks: async () => ({
      installationId,
      repositoryId,
      headSha,
      runs: [
        { ...baseRun, id: 10, appId: 7, conclusion: 'failure' },
        { ...baseRun, id: 11, appId: 8, conclusion: 'success' },
      ],
    }),
    coverage: async () => ({
      binding,
      reports: testIds.map((testId) => ({
        binding,
        testId,
        attribution: 'per-test' as const,
        format: 'lcov' as const,
        provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 },
        bytes: Buffer.from(lcov),
      })),
    }),
  };
}

function runWithFinalHead(
  binding: TestpilotPullRequestBinding,
  testIds: readonly string[],
  readLinks: TestpilotCheckLinkReader,
  finalRead: TestpilotCurrentHeadReader,
) {
  const readHead = vi
    .fn(() => finalRead())
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce(binding);
  return assembleCurrentTestpilotLinks(
    binding,
    changedFiles,
    makeSources(binding, testIds),
    readHead,
    readLinks,
  );
}

describe('TestPilot link read consistency', () => {
  it('keeps test IDs, run IDs, app IDs, and binding stable when a reused buffer mutates during the deferred head check', async () => {
    const row = { testId: 'suite:alpha', checkRunId: 10, appId: 7 };
    const shared = { binding: { ...bindingA }, links: [row] };
    const finalHead = deferred<TestpilotPullRequestBinding>();
    const finalRead = vi.fn(() => finalHead.promise);

    const pending = runWithFinalHead(
      bindingA,
      ['suite:alpha', 'suite:beta'],
      async () => shared,
      finalRead,
    );
    await vi.waitFor(() => expect(finalRead).toHaveBeenCalledOnce());

    // Simulate a reused reader buffer overwriting every field while the final head check is in flight.
    Object.assign(shared.binding, {
      installationId: 99,
      repositoryId: 98,
      repository: 'other/repo',
      head: 'c'.repeat(40),
    });
    Object.assign(row, { testId: 'suite:beta', checkRunId: 11, appId: 8 });
    shared.links.push({ testId: 'suite:gamma', checkRunId: 12, appId: 9 });

    finalHead.resolve(bindingA);
    const result = await pending;

    expect(result).toMatchObject({
      status: 'current',
      binding: bindingA,
      evidenceLevel: 'model_inferred',
      checkAttribution: { status: 'available' },
    });
    if (result.status !== 'current') throw new Error('expected current result');
    if (result.coverage.status !== 'available') throw new Error('expected available coverage');
    expect(result.coverage.files[0]?.ranges[0]?.checks).toEqual([
      { testId: 'suite:alpha', checkRunId: 10, appId: 7, conclusion: 'failure' },
    ]);
  });

  it('keeps a mismatched binding rejected even if repaired before the deferred head check finishes', async () => {
    const shared = {
      binding: { ...bindingB },
      links: [{ testId: 'suite:alpha', checkRunId: 10, appId: 7 }],
    };
    const finalHead = deferred<TestpilotPullRequestBinding>();
    const finalRead = vi.fn(() => finalHead.promise);

    const pending = runWithFinalHead(bindingA, ['suite:alpha'], async () => shared, finalRead);
    await vi.waitFor(() => expect(finalRead).toHaveBeenCalledOnce());

    Object.assign(shared.binding, bindingA);
    finalHead.resolve(bindingA);
    const result = await pending;

    expect(result).toMatchObject({
      status: 'current',
      binding: bindingA,
      evidenceLevel: 'model_inferred',
      checkAttribution: { status: 'unavailable', reason: 'binding_mismatch' },
    });
    if (result.status !== 'current') throw new Error('expected current result');
    if (result.coverage.status !== 'available') throw new Error('expected available coverage');
    expect(result.coverage.files[0]?.ranges[0]?.checks).toEqual([]);
  });

  it('prevents two concurrent requests from exchanging references through a shared reader buffer', async () => {
    const row = { testId: 'suite:alpha', checkRunId: 10, appId: 7 };
    const shared = { binding: { ...bindingA }, links: [row] };
    const readLinks = vi.fn(async () => shared);
    const finalA = deferred<TestpilotPullRequestBinding>();
    const finalB = deferred<TestpilotPullRequestBinding>();
    const readFinalA = vi.fn(() => finalA.promise);
    const readFinalB = vi.fn(() => finalB.promise);

    const pendingA = runWithFinalHead(
      bindingA,
      ['suite:alpha', 'suite:beta'],
      readLinks,
      readFinalA,
    );
    await vi.waitFor(() => expect(readFinalA).toHaveBeenCalledOnce());

    // Reuse the buffer for request B before request A finishes its final head check.
    Object.assign(shared.binding, bindingB);
    Object.assign(row, { testId: 'suite:beta', checkRunId: 11, appId: 8 });
    const pendingB = runWithFinalHead(
      bindingB,
      ['suite:alpha', 'suite:beta'],
      readLinks,
      readFinalB,
    );
    await vi.waitFor(() => expect(readFinalB).toHaveBeenCalledOnce());

    // Overwrite again before either request completes.
    Object.assign(shared.binding, { ...bindingA, head: 'd'.repeat(40) });
    Object.assign(row, { testId: 'suite:gamma', checkRunId: 99, appId: 99 });
    shared.links.splice(0, shared.links.length);

    finalB.resolve(bindingB);
    finalA.resolve(bindingA);
    const [resultA, resultB] = await Promise.all([pendingA, pendingB]);

    expect(resultA.status).toBe('current');
    expect(resultB.status).toBe('current');
    if (resultA.status !== 'current' || resultB.status !== 'current') {
      throw new Error('expected current results');
    }
    if (resultA.coverage.status !== 'available' || resultB.coverage.status !== 'available') {
      throw new Error('expected available coverage');
    }

    expect(resultA.binding).toStrictEqual(bindingA);
    expect(resultB.binding).toStrictEqual(bindingB);
    expect(resultA.binding).not.toBe(resultB.binding);
    expect(resultA.evidenceLevel).toBe('model_inferred');
    expect(resultB.evidenceLevel).toBe('model_inferred');

    const checksA = resultA.coverage.files[0]?.ranges[0]?.checks;
    const checksB = resultB.coverage.files[0]?.ranges[0]?.checks;
    expect(checksA).toEqual([
      { testId: 'suite:alpha', checkRunId: 10, appId: 7, conclusion: 'failure' },
    ]);
    expect(checksB).toEqual([
      { testId: 'suite:beta', checkRunId: 11, appId: 8, conclusion: 'success' },
    ]);
    expect(checksA?.[0]).not.toBe(checksB?.[0]);
  });

  it('distinguishes a changed head from an unavailable link source', async () => {
    const movedHead = deferred<TestpilotPullRequestBinding>();
    const readMoved = vi.fn(() => movedHead.promise);
    const pendingWithheld = runWithFinalHead(
      bindingA,
      ['suite:alpha'],
      async () => ({
        binding: bindingA,
        links: [{ testId: 'suite:alpha', checkRunId: 10, appId: 7 }],
      }),
      readMoved,
    );
    await vi.waitFor(() => expect(readMoved).toHaveBeenCalledOnce());
    movedHead.resolve({ ...bindingA, head: 'e'.repeat(40) });
    const withheld = await pendingWithheld;

    expect(withheld).toStrictEqual({
      status: 'withheld',
      binding: bindingA,
      reason: 'head_moved',
      evidenceLevel: 'model_inferred',
    });

    const unavailable = await runWithFinalHead(
      bindingA,
      ['suite:alpha'],
      async () => {
        throw new Error('sensitive link error');
      },
      async () => bindingA,
    );
    expect(unavailable).toMatchObject({
      status: 'current',
      binding: bindingA,
      evidenceLevel: 'model_inferred',
      checks: { status: 'available' },
      coverage: {
        status: 'available',
        files: [{ ranges: [{ testIds: ['suite:alpha'], checks: [] }] }],
      },
      checkAttribution: { status: 'unavailable', reason: 'links_unavailable' },
    });
    expect(JSON.stringify(unavailable)).not.toContain('sensitive link error');
  });

  it('retains existing attribution validation for invalid link rows', async () => {
    const result = await runWithFinalHead(
      bindingA,
      ['suite:alpha'],
      async () => ({
        binding: bindingA,
        links: [{ testId: 'suite:alpha', checkRunId: 0, appId: 7 }],
      }),
      async () => bindingA,
    );

    expect(result).toMatchObject({
      status: 'current',
      binding: bindingA,
      evidenceLevel: 'model_inferred',
      checkAttribution: { status: 'unavailable', reason: 'invalid_data' },
    });
    if (result.status !== 'current') throw new Error('expected current result');
    if (result.coverage.status !== 'available') throw new Error('expected available coverage');
    expect(result.coverage.files[0]?.ranges[0]?.checks).toEqual([]);
  });
});
