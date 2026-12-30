import { describe, expect, it, vi } from 'vitest';
import {
  composeTestpilotReportShards,
  type ChangedFile,
  type ExpectedTestShard,
  type TestCoverageReport,
  type TestCoverageShard,
} from '@ctr/evidence';
import {
  assembleCurrentTestpilotHeadEvidence,
  type TestpilotPullRequestBinding,
} from '../src/testpilot-current-head.js';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';
import { createTestpilotShardedCoverageSource } from '../src/testpilot-sharded-head.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const REPO = 'org/repo';

const baseBinding = (): TestpilotPullRequestBinding => ({
  installationId: 10,
  repositoryId: 20,
  repository: REPO,
  pullRequestNumber: 42,
  head: HEAD_A,
});

const evidenceBinding = () => ({
  installationId: 10,
  repositoryId: 20,
  repository: REPO,
  head: HEAD_A,
});

const lineBinding = () => ({ repository: REPO, head: HEAD_A });

const provenance = { toolName: 'coverage', toolVersion: '1.0.0', tier: 1 as const };

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const lcov = (path: string, lines: readonly [number, number][]): Uint8Array =>
  encode(`SF:${path}\n${lines.map(([ln, hit]) => `DA:${ln},${hit}`).join('\n')}\nend_of_record\n`);

const cobertura = (path: string, lines: readonly [number, number][]): Uint8Array =>
  encode(
    `<?xml version="1.0" encoding="UTF-8"?>
<coverage version="1.0">
  <packages>
    <package name="pkg">
      <classes>
        <class name="App" filename="${path}">
          <lines>
            ${lines.map(([ln, hit]) => `<line number="${ln}" hits="${hit}"/>`).join('\n            ')}
          </lines>
        </class>
      </classes>
    </package>
  </packages>
</coverage>`,
  );

const makeRun = (id: number, name: string, conclusion = 'success', headSha = HEAD_A) => ({
  id,
  appId: 7,
  name,
  headSha,
  status: 'completed' as const,
  conclusion,
});

const makeExpected = (testId: string, executionId: string, shardId: string): ExpectedTestShard => ({
  binding: lineBinding(),
  testId,
  executionId,
  shardId,
});

const makeShard = (
  testId: string,
  executionId: string,
  shardId: string,
  format: 'lcov' | 'cobertura-xml',
  bytes: Uint8Array,
): TestCoverageShard => ({
  binding: lineBinding(),
  testId,
  executionId,
  shardId,
  attribution: 'per-test',
  format,
  provenance,
  bytes,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('testpilot sharded head evidence', () => {
  it('re-exports composeTestpilotReportShards from @ctr/evidence', () => {
    expect(typeof composeTestpilotReportShards).toBe('function');
  });

  it('matches unsharded coverage output for mixed LCOV and Cobertura shards with overlapping tests, zero-hit, and uninstrumented ranges', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 6 }] }];
    // test-alpha: shard 1 (LCOV) covers line 1, zero-hits lines 2 & 3;
    //             shard 2 (Cobertura) covers line 2, zero-hits line 4.
    //             Lines 5 & 6 are uninstrumented for test-alpha.
    // test-beta:  shard 1 (Cobertura) covers lines 2 & 3, zero-hits line 4.
    //             Lines 1, 5 & 6 are uninstrumented for test-beta.
    // Combined expectations:
    //   1: covered [test-alpha]
    //   2: covered [test-alpha, test-beta]
    //   3: covered [test-beta]
    //   4: unknown (zero-hit by both, never covered)
    //   5-6: not_instrumented (uninstrumented in every test)
    const expected: ExpectedTestShard[] = [
      makeExpected('test-alpha', 'exec-alpha-1', 'shard-1'),
      makeExpected('test-alpha', 'exec-alpha-1', 'shard-2'),
      makeExpected('test-beta', 'exec-beta-1', 'shard-1'),
    ];
    const shards: TestCoverageShard[] = [
      makeShard(
        'test-alpha',
        'exec-alpha-1',
        'shard-1',
        'lcov',
        lcov('src/app.ts', [
          [1, 1],
          [2, 0],
          [3, 0],
        ]),
      ),
      makeShard(
        'test-alpha',
        'exec-alpha-1',
        'shard-2',
        'cobertura-xml',
        cobertura('src/app.ts', [
          [2, 1],
          [4, 0],
        ]),
      ),
      makeShard(
        'test-beta',
        'exec-beta-1',
        'shard-1',
        'cobertura-xml',
        cobertura('src/app.ts', [
          [2, 2],
          [3, 1],
          [4, 0],
        ]),
      ),
    ];

    const unshardedReports: TestCoverageReport[] = [
      {
        binding: lineBinding(),
        testId: 'test-alpha',
        attribution: 'per-test',
        format: 'lcov',
        provenance,
        bytes: lcov('src/app.ts', [
          [1, 1],
          [2, 1],
          [3, 0],
          [4, 0],
        ]),
      },
      {
        binding: lineBinding(),
        testId: 'test-beta',
        attribution: 'per-test',
        format: 'cobertura-xml',
        provenance,
        bytes: cobertura('src/app.ts', [
          [2, 2],
          [3, 1],
          [4, 0],
        ]),
      },
    ];

    const checks = async () => ({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(101, 'unit-tests', 'failure')],
    });
    const readCurrentHead = vi.fn(async () => baseBinding());

    const shardedResult = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks,
        coverage: createTestpilotShardedCoverageSource(
          evidenceBinding(),
          expected,
          async () => shards,
        ),
      },
      readCurrentHead,
    );

    const unshardedResult = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks,
        coverage: async () => ({ binding: evidenceBinding(), reports: unshardedReports }),
      },
      readCurrentHead,
    );

    expect(shardedResult.status).toBe('current');
    expect(unshardedResult.status).toBe('current');
    if (shardedResult.status !== 'current' || unshardedResult.status !== 'current') {
      throw new Error('expected current results');
    }

    expect(shardedResult.evidenceLevel).toBe('model_inferred');
    expect(shardedResult.evidence.evidenceLevel).toBe('model_inferred');
    expect(shardedResult.evidence).toEqual(unshardedResult.evidence);
    expect(shardedResult.evidence.coverage).toEqual({
      status: 'available',
      summary: { changedLines: 6, coveredLines: 3 },
      files: [
        {
          path: 'src/app.ts',
          ranges: [
            { start: 1, end: 1, kind: 'covered', testIds: ['test-alpha'] },
            { start: 2, end: 2, kind: 'covered', testIds: ['test-alpha', 'test-beta'] },
            { start: 3, end: 3, kind: 'covered', testIds: ['test-beta'] },
            { start: 4, end: 4, kind: 'unknown', testIds: [] },
            { start: 5, end: 6, kind: 'not_instrumented', testIds: [] },
          ],
        },
      ],
    });
  });

  it('deduplicates identical shard deliveries and preserves valid checks when duplicate shards conflict', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];
    const expected: ExpectedTestShard[] = [makeExpected('test-a', 'exec-a', 'shard-1')];
    const shard = makeShard('test-a', 'exec-a', 'shard-1', 'lcov', lcov('src/app.ts', [[1, 1]]));
    const identicalCopy = makeShard(
      'test-a',
      'exec-a',
      'shard-1',
      'lcov',
      lcov('src/app.ts', [[1, 1]]),
    );
    const conflictingCopy = makeShard(
      'test-a',
      'exec-a',
      'shard-1',
      'lcov',
      lcov('src/app.ts', [[1, 0]]),
    );
    const checks = async () => ({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(201, 'ci')],
    });
    const readCurrentHead = vi.fn(async () => baseBinding());

    const deduped = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks,
        coverage: createTestpilotShardedCoverageSource(evidenceBinding(), expected, async () => [
          shard,
          identicalCopy,
        ]),
      },
      readCurrentHead,
    );

    expect(deduped.status).toBe('current');
    if (deduped.status !== 'current') throw new Error('expected current');
    expect(deduped.evidence.coverage.status).toBe('available');
    expect(deduped.evidence.evidenceLevel).toBe('model_inferred');

    const conflicted = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks,
        coverage: createTestpilotShardedCoverageSource(evidenceBinding(), expected, async () => [
          shard,
          conflictingCopy,
        ]),
      },
      readCurrentHead,
    );

    expect(conflicted.status).toBe('current');
    if (conflicted.status !== 'current') throw new Error('expected current');
    expect(conflicted.evidenceLevel).toBe('model_inferred');
    expect(conflicted.evidence.checks).toEqual({
      status: 'available',
      runs: [makeRun(201, 'ci')],
    });
    expect(conflicted.evidence.coverage).toEqual({
      status: 'unavailable',
      reason: 'invalid_data',
    });
  });

  it('returns unavailable coverage for a missing shard without losing valid check observations', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 3 }] }];
    const expected: ExpectedTestShard[] = [
      makeExpected('test-a', 'exec-a', 'shard-1'),
      makeExpected('test-a', 'exec-a', 'shard-2'),
    ];
    const onlyShard = makeShard(
      'test-a',
      'exec-a',
      'shard-1',
      'lcov',
      lcov('src/app.ts', [[1, 1]]),
    );

    const result = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(301, 'ci-checks', 'failure')],
        }),
        coverage: createTestpilotShardedCoverageSource(evidenceBinding(), expected, async () => [
          onlyShard,
        ]),
      },
      async () => baseBinding(),
    );

    expect(result.status).toBe('current');
    if (result.status !== 'current') throw new Error('expected current');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidence.checks).toEqual({
      status: 'available',
      runs: [makeRun(301, 'ci-checks', 'failure')],
    });
    expect(result.evidence.coverage).toEqual({
      status: 'unavailable',
      reason: 'invalid_data',
    });
  });

  it('returns unavailable coverage for wrong executionId without losing valid checks', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];
    const expected: ExpectedTestShard[] = [makeExpected('test-a', 'exec-expected', 'shard-1')];
    const wrongExec = makeShard(
      'test-a',
      'exec-other',
      'shard-1',
      'cobertura-xml',
      cobertura('src/app.ts', [[1, 1]]),
    );

    const result = await assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(401, 'ci-checks')],
        }),
        coverage: createTestpilotShardedCoverageSource(evidenceBinding(), expected, async () => [
          wrongExec,
        ]),
      },
      async () => baseBinding(),
    );

    expect(result.status).toBe('current');
    if (result.status !== 'current') throw new Error('expected current');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidence.checks).toEqual({
      status: 'available',
      runs: [makeRun(401, 'ci-checks')],
    });
    expect(result.evidence.coverage).toEqual({
      status: 'unavailable',
      reason: 'invalid_data',
    });
  });

  it('withholds combined evidence when a push happens while sharded coverage is being collected', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];
    const expected: ExpectedTestShard[] = [makeExpected('test-secret', 'exec-1', 'shard-1')];
    const shardDeferred = deferred<readonly TestCoverageShard[]>();
    const finalRead = deferred<TestpilotPullRequestBinding>();
    const readCurrentHead = vi
      .fn<() => Promise<TestpilotPullRequestBinding>>()
      .mockResolvedValueOnce(baseBinding())
      .mockReturnValueOnce(finalRead.promise);

    const pending = assembleCurrentTestpilotHeadEvidence(
      baseBinding(),
      changes,
      {
        checks: async () => ({
          installationId: 10,
          repositoryId: 20,
          headSha: HEAD_A,
          runs: [makeRun(501, 'stale-sharded-ci')],
        }),
        coverage: createTestpilotShardedCoverageSource(
          evidenceBinding(),
          expected,
          () => shardDeferred.promise,
        ),
      },
      readCurrentHead,
    );

    await new Promise((resolve) => setImmediate(resolve));
    shardDeferred.resolve([
      makeShard('test-secret', 'exec-1', 'shard-1', 'lcov', lcov('src/app.ts', [[1, 1]])),
    ]);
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
    expect(serialized).not.toContain('stale-sharded-ci');
    expect(serialized).not.toContain('test-secret');
    expect(serialized).not.toContain('501');
  });

  it('snapshots the trusted expected inventory so later caller mutation cannot alter it', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];
    const mutableExpected: ExpectedTestShard[] = [
      makeExpected('test-a', 'exec-a', 'shard-1'),
      makeExpected('test-b', 'exec-b', 'shard-1'),
    ];
    const source = createTestpilotShardedCoverageSource(
      evidenceBinding(),
      mutableExpected,
      async () => [makeShard('test-a', 'exec-a', 'shard-1', 'lcov', lcov('src/app.ts', [[1, 1]]))],
    );

    // Caller removes the second expected shard after creating the source.
    mutableExpected.pop();

    const result = await assembleTestpilotHeadEvidence(evidenceBinding(), changes, {
      checks: async () => ({
        installationId: 10,
        repositoryId: 20,
        headSha: HEAD_A,
        runs: [makeRun(601, 'ci')],
      }),
      coverage: source,
    });

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.checks).toEqual({ status: 'available', runs: [makeRun(601, 'ci')] });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'invalid_data' });
  });

  it('rejects ambiguous or partial sharded coverage source shapes without losing checks', async () => {
    const changes: ChangedFile[] = [{ path: 'src/app.ts', lines: [{ start: 1, end: 2 }] }];
    const checks = async () => ({
      installationId: 10,
      repositoryId: 20,
      headSha: HEAD_A,
      runs: [makeRun(701, 'ci')],
    });

    const both = await assembleTestpilotHeadEvidence(evidenceBinding(), changes, {
      checks,
      coverage: async () =>
        ({
          binding: evidenceBinding(),
          reports: [],
          expected: [],
          shards: [],
        }) as unknown as {
          binding: ReturnType<typeof evidenceBinding>;
          reports: TestCoverageReport[];
        },
    });
    expect(both.checks.status).toBe('available');
    expect(both.coverage).toEqual({ status: 'unavailable', reason: 'invalid_data' });

    const shardsOnly = await assembleTestpilotHeadEvidence(evidenceBinding(), changes, {
      checks,
      coverage: async () =>
        ({
          binding: evidenceBinding(),
          shards: [],
        }) as unknown as {
          binding: ReturnType<typeof evidenceBinding>;
          expected: ExpectedTestShard[];
          shards: TestCoverageShard[];
        },
    });
    expect(shardsOnly.checks.status).toBe('available');
    expect(shardsOnly.coverage).toEqual({ status: 'unavailable', reason: 'invalid_data' });
  });
});
