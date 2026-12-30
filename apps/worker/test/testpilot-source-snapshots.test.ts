import { describe, expect, it } from 'vitest';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, repository: 'org/repo', head };
const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 3 }] }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const report = (testId: string, bytes: Uint8Array) => ({
  binding: { repository: binding.repository, head },
  testId,
  attribution: 'per-test' as const,
  format: 'lcov' as const,
  provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 as const },
  bytes,
});

describe('TestPilot source snapshots', () => {
  it('captures check rows as soon as checks resolve while coverage is pending', async () => {
    const checksGate = deferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: {
        id: number;
        appId: number;
        name: string;
        headSha: string;
        status: 'completed';
        conclusion: string;
      }[];
    }>();
    const coverageGate = deferred<{
      binding: typeof binding;
      reports: ReturnType<typeof report>[];
    }>();
    const runs = [
      {
        id: 3,
        appId: 4,
        name: 'ci',
        headSha: head,
        status: 'completed' as const,
        conclusion: 'success',
      },
    ];
    const pending = assembleTestpilotHeadEvidence(binding, changes, {
      checks: () => checksGate.promise,
      coverage: () => coverageGate.promise,
    });

    checksGate.resolve({ installationId: 1, repositoryId: 2, headSha: head, runs });
    await new Promise((resolve) => setImmediate(resolve));
    runs[0]!.headSha = 'b'.repeat(40);
    runs[0]!.name = 'mutated';
    coverageGate.resolve({ binding, reports: [] });

    const result = await pending;
    expect(result.checks).toEqual({
      status: 'available',
      runs: [
        { id: 3, appId: 4, name: 'ci', headSha: head, status: 'completed', conclusion: 'success' },
      ],
    });
    expect(result.coverage.status).toBe('available');
  });

  it('captures coverage reports as soon as coverage resolves while checks are pending', async () => {
    const checksGate = deferred<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: [];
    }>();
    const coverageGate = deferred<{
      binding: typeof binding;
      reports: ReturnType<typeof report>[];
    }>();
    const bytes = new TextEncoder().encode('SF:a.ts\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record\n');
    const reports = [report('suite-one', bytes)];
    const pending = assembleTestpilotHeadEvidence(binding, changes, {
      checks: () => checksGate.promise,
      coverage: () => coverageGate.promise,
    });

    coverageGate.resolve({ binding, reports });
    await new Promise((resolve) => setImmediate(resolve));
    reports[0]!.testId = 'mutated-suite';
    reports[0]!.binding.head = 'b'.repeat(40);
    bytes.fill(0);
    checksGate.resolve({ installationId: 1, repositoryId: 2, headSha: head, runs: [] });

    const result = await pending;
    expect(result.checks).toEqual({ status: 'available', runs: [] });
    expect(result.coverage).toEqual({
      status: 'available',
      summary: { changedLines: 3, coveredLines: 1 },
      files: [
        {
          path: 'a.ts',
          ranges: [
            { start: 1, end: 1, kind: 'covered', testIds: ['suite-one'] },
            { start: 2, end: 3, kind: 'unknown', testIds: [] },
          ],
        },
      ],
    });
  });
});
