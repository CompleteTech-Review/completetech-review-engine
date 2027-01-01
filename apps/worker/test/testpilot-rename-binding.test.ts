import { describe, expect, it } from 'vitest';
import { buildTestpilotLineMap } from '@ctr/evidence';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const staleHead = 'b'.repeat(40);
const binding = { installationId: 11, repositoryId: 22, repository: 'org/repo', head };
const checkInventory = {
  installationId: binding.installationId,
  repositoryId: binding.repositoryId,
  headSha: head,
  runs: [
    {
      id: 31,
      appId: 41,
      name: 'ci',
      headSha: head,
      status: 'completed' as const,
      conclusion: 'success',
    },
  ],
};

function report(
  testId: string,
  records: readonly { path: string; hits: readonly number[] }[],
  reportHead = head,
) {
  const bytes = records
    .map(
      ({ path, hits }) =>
        `SF:${path}\n${hits.map((hit, index) => `DA:${index + 1},${hit}`).join('\n')}\nend_of_record`,
    )
    .join('\n');
  return {
    binding: { repository: binding.repository, head: reportHead },
    testId,
    attribution: 'per-test' as const,
    format: 'lcov' as const,
    provenance: { toolName: 'lcov-fixture', toolVersion: '1', tier: 1 as const },
    bytes: Buffer.from(`${bytes}\n`),
  };
}

function sources(reports: ReturnType<typeof report>[]) {
  return {
    checks: async (requestedHead: string) => {
      expect(requestedHead).toBe(head);
      return checkInventory;
    },
    coverage: async () => ({ binding, reports }),
  };
}

describe('TestPilot rename path binding', () => {
  it('leaves destination ranges unknown when reports contain only the stale source path', async () => {
    const changed = [{ path: 'src/new-name.ts', lines: [{ start: 1, end: 3 }] }];
    const reports = [report('old-test', [{ path: 'src/old-name.ts', hits: [1, 1, 1] }])];
    const result = await assembleTestpilotHeadEvidence(binding, changed, sources(reports));

    expect(result.checks).toEqual({ status: 'available', runs: checkInventory.runs });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.coverage).toMatchObject({
      status: 'available',
      files: [
        { path: 'src/new-name.ts', ranges: [{ start: 1, end: 3, kind: 'unknown', testIds: [] }] },
      ],
    });
  });

  it('attributes a destination only to its exact-path test when both old and new paths occur', async () => {
    const changed = [{ path: 'src/new-name.ts', lines: [{ start: 1, end: 4 }] }];
    const reports = [
      report('old-owner', [{ path: 'src/old-name.ts', hits: [1, 1, 1, 1] }]),
      report('new-owner', [{ path: 'src/new-name.ts', hits: [1, 0, 1, 0] }]),
    ];
    const result = await assembleTestpilotHeadEvidence(binding, changed, sources(reports));
    const lineMap = buildTestpilotLineMap(binding, changed, reports);

    expect(result.coverage.status).toBe('available');
    if (result.coverage.status !== 'available') throw new Error('coverage missing');
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 1, kind: 'covered', testIds: ['new-owner'] },
      { start: 2, end: 2, kind: 'unknown', testIds: [] },
      { start: 3, end: 3, kind: 'covered', testIds: ['new-owner'] },
      { start: 4, end: 4, kind: 'unknown', testIds: [] },
    ]);
    expect(lineMap.files[0]?.covered).toEqual([
      { start: 1, end: 1, testIds: ['new-owner'] },
      { start: 3, end: 3, testIds: ['new-owner'] },
    ]);
    expect(result.coverage.summary).toEqual({ changedLines: 4, coveredLines: 2 });
  });

  it('does not bind a reused filename in another directory to the destination', async () => {
    const changed = [{ path: 'src/new/file.ts', lines: [{ start: 1, end: 2 }] }];
    const result = await assembleTestpilotHeadEvidence(
      binding,
      changed,
      sources([report('unrelated', [{ path: 'archive/file.ts', hits: [1, 1] }])]),
    );
    expect(result.coverage).toMatchObject({
      status: 'available',
      files: [
        { path: 'src/new/file.ts', ranges: [{ start: 1, end: 2, kind: 'unknown', testIds: [] }] },
      ],
    });
  });

  it('requires exact case for a case-only rename', async () => {
    const changed = [{ path: 'src/Widget.ts', lines: [{ start: 1, end: 2 }] }];
    const result = await assembleTestpilotHeadEvidence(
      binding,
      changed,
      sources([report('old-case', [{ path: 'src/widget.ts', hits: [1, 1] }])]),
    );
    expect(result.coverage).toMatchObject({
      status: 'available',
      files: [
        { path: 'src/Widget.ts', ranges: [{ start: 1, end: 2, kind: 'unknown', testIds: [] }] },
      ],
    });
  });

  it('does not use a matching basename when destination instrumentation is absent', async () => {
    const changed = [{ path: 'packages/new/file.ts', lines: [{ start: 1, end: 3 }] }];
    const result = await assembleTestpilotHeadEvidence(
      binding,
      changed,
      sources([report('historical-name', [{ path: 'packages/old/file.ts', hits: [1, 1, 1] }])]),
    );
    expect(result.coverage).toMatchObject({
      status: 'available',
      files: [
        {
          path: 'packages/new/file.ts',
          ranges: [{ start: 1, end: 3, kind: 'unknown', testIds: [] }],
        },
      ],
    });
  });

  it('keeps valid checks available when the coverage report head is stale', async () => {
    const changed = [{ path: 'src/new-name.ts', lines: [{ start: 1, end: 2 }] }];
    const result = await assembleTestpilotHeadEvidence(
      binding,
      changed,
      sources([report('stale-report', [{ path: 'src/new-name.ts', hits: [1, 1] }], staleHead)]),
    );
    expect(result.checks).toEqual({ status: 'available', runs: checkInventory.runs });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
