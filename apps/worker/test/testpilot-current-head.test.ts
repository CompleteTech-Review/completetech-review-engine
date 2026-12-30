import { describe, expect, it, vi } from 'vitest';
import type { TestCoverageReport } from '@ctr/evidence';
import {
  assembleCurrentTestpilotHeadEvidence,
  type TestpilotPullRequestBinding,
} from '../src/testpilot-current-head.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

const baseBinding = (): TestpilotPullRequestBinding => ({
  installationId: 10,
  repositoryId: 20,
  repository: 'org/repo',
  pullRequestNumber: 42,
  head: HEAD_A,
});

const changes = [{ path: 'src/app.ts', lines: [{ start: 1, end: 4 }] }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeRun = (id: number, name: string, headSha = HEAD_A) => ({
  id,
  appId: 7,
  name,
  headSha,
  status: 'completed' as const,
  conclusion: 'success',
});

const makeReport = (testId: string, lcov: string, head = HEAD_A): TestCoverageReport => ({
  binding: { repository: 'org/repo', head },
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance: { toolName: 'coverage', toolVersion: '1.0.0', tier: 1 },
  bytes: new TextEncoder().encode(lcov),
});

describe('assembleCurrentTestpilotHeadEvidence', () => {
  it('returns assembled evidence with overlapping per-test reports when head stays current', async () => {
    const binding = baseBinding();
    const initialRead = deferred<TestpilotPullRequestBinding>();
    const checksRead = deferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: ReturnType<typeof makeRun>[];
    }>();
    const coverageRead = deferred<{
      binding: Omit<TestpilotPullRequestBinding, 'pullRequestNumber'>;
      reports: TestCoverageReport[];
    }>();
    const finalRead = deferred<TestpilotPullRequestBinding>();

    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockReturnValueOnce(initialRead.promise)
      .mockReturnValueOnce(finalRead.promise);

    const pending = assembleCurrentTestpilotHeadEvidence(
      binding,
      changes,
      {
        checks: () => checksRead.promise,
        coverage: () => coverageRead.promise,
      },
      readCurrentHead,
    );

    initialRead.resolve(baseBinding());
    await new Promise((resolve) => setImmediate(resolve));

    checksRead.resolve({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(101, 'unit-tests')],
    });
    coverageRead.resolve({
      binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_A },
      reports: [
        makeReport('test-alpha', 'SF:src/app.ts\nDA:1,1\nDA:2,1\nDA:3,0\nDA:4,0\nend_of_record\n'),
        makeReport('test-beta', 'SF:src/app.ts\nDA:1,0\nDA:2,1\nDA:3,1\nDA:4,0\nend_of_record\n'),
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));

    finalRead.resolve(baseBinding());
    const result = await pending;

    expect(readCurrentHead).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('current');
    expect(result.evidenceLevel).toBe('model_inferred');
    if (result.status !== 'current') throw new Error('expected current');
    expect(result.binding).toEqual(baseBinding());
    expect(result.evidence.evidenceLevel).toBe('model_inferred');
    expect(result.evidence.checks).toEqual({
      status: 'available',
      runs: [makeRun(101, 'unit-tests')],
    });
    expect(result.evidence.coverage).toEqual({
      status: 'available',
      summary: { changedLines: 4, coveredLines: 3 },
      files: [
        {
          path: 'src/app.ts',
          ranges: [
            { start: 1, end: 1, kind: 'covered', testIds: ['test-alpha'] },
            { start: 2, end: 2, kind: 'covered', testIds: ['test-alpha', 'test-beta'] },
            { start: 3, end: 3, kind: 'covered', testIds: ['test-beta'] },
            { start: 4, end: 4, kind: 'unknown', testIds: [] },
          ],
        },
      ],
    });
  });

  it('withholds and does not call sources on a stale initial observation', async () => {
    const initialRead = deferred<TestpilotPullRequestBinding>();
    const checks = vi.fn();
    const coverage = vi.fn();
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockReturnValueOnce(initialRead.promise);

    const pending = assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      { checks, coverage },
      readCurrentHead,
    );

    initialRead.resolve({ ...baseBinding(), head: HEAD_B });
    const result = await pending;

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'head_moved',
      evidenceLevel: 'model_inferred',
    });
    expect(readCurrentHead).toHaveBeenCalledTimes(1);
    expect(checks).not.toHaveBeenCalled();
    expect(coverage).not.toHaveBeenCalled();
  });

  it('withholds when a push happens while checks are in flight and leaks no stale check details', async () => {
    const checksRead = deferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: ReturnType<typeof makeRun>[];
    }>();
    const coverageRead = deferred<{
      binding: Omit<TestpilotPullRequestBinding, 'pullRequestNumber'>;
      reports: TestCoverageReport[];
    }>();
    const finalRead = deferred<TestpilotPullRequestBinding>();
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValueOnce(baseBinding())
      .mockReturnValueOnce(finalRead.promise);

    const pending = assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: () => checksRead.promise,
        coverage: () => coverageRead.promise,
      },
      readCurrentHead,
    );

    // Coverage completes first while checks are still pending.
    coverageRead.resolve({
      binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_A },
      reports: [makeReport('test-secret', 'SF:src/app.ts\nDA:1,1\nend_of_record\n')],
    });
    await new Promise((resolve) => setImmediate(resolve));

    // A push occurs while checks are running; checks still resolve with the old head.
    checksRead.resolve({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(999, 'stale-check-secret-name')],
    });
    await new Promise((resolve) => setImmediate(resolve));

    finalRead.resolve({ ...baseBinding(), head: HEAD_B });
    const result = await pending;

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'head_moved',
      evidenceLevel: 'model_inferred',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('stale-check-secret-name');
    expect(serialized).not.toContain('999');
    expect(serialized).not.toContain('test-secret');
    expect(serialized).not.toContain(HEAD_B);
  });

  it('withholds when a push happens while coverage is in flight and leaks no stale details or errors', async () => {
    const checksRead = deferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: ReturnType<typeof makeRun>[];
    }>();
    const coverageRead = deferred<{
      binding: Omit<TestpilotPullRequestBinding, 'pullRequestNumber'>;
      reports: TestCoverageReport[];
    }>();
    const finalRead = deferred<TestpilotPullRequestBinding>();
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValueOnce(baseBinding())
      .mockReturnValueOnce(finalRead.promise);

    const pending = assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: () => checksRead.promise,
        coverage: () => coverageRead.promise,
      },
      readCurrentHead,
    );

    checksRead.resolve({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(777, 'stale-ci-run')],
    });
    await new Promise((resolve) => setImmediate(resolve));

    coverageRead.reject(new Error('sensitive-coverage-error-detail'));
    await new Promise((resolve) => setImmediate(resolve));

    finalRead.resolve({ ...baseBinding(), head: HEAD_B });
    const result = await pending;

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'head_moved',
      evidenceLevel: 'model_inferred',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('stale-ci-run');
    expect(serialized).not.toContain('777');
    expect(serialized).not.toContain('sensitive-coverage-error-detail');
  });

  it('withholds when the final current-head read fails and leaks no source or reader errors', async () => {
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValueOnce(baseBinding())
      .mockRejectedValueOnce(new Error('private-head-reader-failure'));

    const result = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(55, 'do-not-return')],
        }),
        coverage: async () => {
          throw new Error('private-coverage-failure');
        },
      },
      readCurrentHead,
    );

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'head_check_unavailable',
      evidenceLevel: 'model_inferred',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('do-not-return');
    expect(serialized).not.toContain('private-head-reader-failure');
    expect(serialized).not.toContain('private-coverage-failure');
  });

  it('withholds when pull request identity changes on the final read', async () => {
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValueOnce(baseBinding())
      .mockResolvedValueOnce({ ...baseBinding(), pullRequestNumber: 99 });

    const result = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(12, 'wrong-pr-check')],
        }),
        coverage: async () => ({
          binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_A },
          reports: [],
        }),
      },
      readCurrentHead,
    );

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'identity_mismatch',
      evidenceLevel: 'model_inferred',
    });
    expect(JSON.stringify(result)).not.toContain('wrong-pr-check');
  });

  it('withholds when initial observation is invalid or has a throwing getter', async () => {
    const throwing = Object.defineProperty({ ...baseBinding() }, 'head', {
      get() {
        throw new Error('getter-boom');
      },
    }) as TestpilotPullRequestBinding;
    const checks = vi.fn();
    const coverage = vi.fn();

    const result = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      { checks, coverage },
      async () => throwing,
    );

    expect(result).toEqual({
      status: 'withheld',
      binding: baseBinding(),
      reason: 'invalid_observation',
      evidenceLevel: 'model_inferred',
    });
    expect(JSON.stringify(result)).not.toContain('getter-boom');
    expect(checks).not.toHaveBeenCalled();
    expect(coverage).not.toHaveBeenCalled();
  });

  it('preserves unavailable checks vs unavailable coverage when head stays current without leaking source errors', async () => {
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValue(baseBinding());

    const checksDown = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => {
          throw new Error('checks-internal-secret-error');
        },
        coverage: async () => ({
          binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_A },
          reports: [],
        }),
      },
      readCurrentHead,
    );

    expect(checksDown.status).toBe('current');
    if (checksDown.status !== 'current') throw new Error('expected current');
    expect(checksDown.evidence.checks).toEqual({
      status: 'unavailable',
      reason: 'source_unavailable',
    });
    expect(checksDown.evidence.coverage.status).toBe('available');
    expect(JSON.stringify(checksDown)).not.toContain('checks-internal-secret-error');

    const coverageDown = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(1, 'ci')],
        }),
        coverage: async () => ({
          binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_B },
          reports: [],
        }),
      },
      readCurrentHead,
    );

    expect(coverageDown.status).toBe('current');
    if (coverageDown.status !== 'current') throw new Error('expected current');
    expect(coverageDown.evidence.checks.status).toBe('available');
    expect(coverageDown.evidence.coverage).toEqual({
      status: 'unavailable',
      reason: 'binding_mismatch',
    });
  });

  it('snapshots the expected binding once so caller mutation during async reads cannot alter comparison', async () => {
    const mutable: {
      installationId: number;
      repositoryId: number;
      repository: string;
      pullRequestNumber: number;
      head: string;
    } = baseBinding();
    const initialRead = deferred<TestpilotPullRequestBinding>();
    const checksRead = vi.fn(async () => ({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(2, 'ci')],
    }));
    const coverageRead = vi.fn(async () => ({
      binding: { installationId: 10, repositoryId: 20, repository: 'org/repo', head: HEAD_A },
      reports: [],
    }));
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockReturnValueOnce(initialRead.promise)
      .mockResolvedValueOnce(baseBinding());

    const pending = assembleCurrentTestpilotHeadEvidence(
      mutable,
      changes,
      { checks: checksRead, coverage: coverageRead },
      readCurrentHead,
    );

    mutable.head = HEAD_B;
    mutable.pullRequestNumber = 999;
    initialRead.resolve(baseBinding());
    const result = await pending;

    expect(result.status).toBe('current');
    expect(result.binding).toEqual(baseBinding());
    expect(checksRead).toHaveBeenCalledWith(HEAD_A);
  });

  it('rejects an invalid expected binding before calling any reader', async () => {
    const readCurrentHead = vi.fn();
    const checks = vi.fn();
    const coverage = vi.fn();

    await expect(
      assembleCurrentTestpilotHeadEvidence(
        { ...baseBinding(), pullRequestNumber: 0 },
        changes,
        { checks, coverage },
        readCurrentHead,
      ),
    ).rejects.toThrow('invalid binding');
    expect(readCurrentHead).not.toHaveBeenCalled();
    expect(checks).not.toHaveBeenCalled();
    expect(coverage).not.toHaveBeenCalled();
  });
});
