import { describe, expect, it, vi } from 'vitest';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const root = '/checkout/project';
const provenance = { toolName: 'coverage', toolVersion: '1.0.0', tier: 0 as const };
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

const reportText = {
  lcov: `SF:${root}/src/a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n`,
  cobertura: `<coverage><packages><package><classes><class filename="${root}/src/a.ts"><lines><line number="2" hits="1"/><line number="3" hits="1"/></lines></class><class filename="${root}/src/only-b.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`,
};

function request(options: {
  runId: string;
  head: string;
  snapshotId: string;
  artifactId: string;
  format: 'lcov' | 'cobertura-xml';
  bytes: string;
  changedStart: number;
}): ToolPackRequest {
  const toolId = options.format === 'lcov' ? 'coverage-lcov' : 'coverage-cobertura';
  return {
    pack: {
      schemaVersion: 1,
      tools: { [toolId]: { version: '1.0.0', normalizer: options.format } },
    },
    toolId,
    version: '1.0.0',
    configurationRef: 'coverage-config-v1',
    snapshot: {
      tenantId,
      reviewRunId: options.runId,
      headSha: options.head,
      snapshotId: options.snapshotId,
      contentHash: 'b'.repeat(64),
    },
    binding: {
      tenantId,
      reviewRunId: options.runId,
      artifactId: options.artifactId,
      headSha: options.head,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      { path: 'src/a.ts', lines: [{ start: options.changedStart, end: options.changedStart + 3 }] },
      { path: 'src/only-b.ts', lines: [{ start: 1, end: 1 }] },
      { path: 'src/absent.ts', lines: [{ start: 1, end: 1 }] },
    ],
  };
}

describe('TestPilot tool-pack line replay', () => {
  it('maps captured LCOV and Cobertura ingestion bytes with separately trusted identities across heads', async () => {
    const invocations = [
      {
        runId: '22222222-2222-2222-2222-222222222222',
        head: 'c'.repeat(40),
        snapshotId: '44444444-4444-4444-4444-444444444444',
        artifactId: '33333333-3333-3333-3333-333333333333',
        format: 'lcov' as const,
        testId: 'test-a',
        bytes: reportText.lcov,
        changedStart: 1,
      },
      {
        runId: '22222222-2222-2222-2222-222222222222',
        head: 'c'.repeat(40),
        snapshotId: '44444444-4444-4444-4444-444444444444',
        artifactId: '55555555-5555-5555-5555-555555555555',
        format: 'cobertura-xml' as const,
        testId: 'test-b',
        bytes: reportText.cobertura,
        changedStart: 1,
      },
      {
        runId: '77777777-7777-7777-7777-777777777777',
        head: 'd'.repeat(40),
        snapshotId: '88888888-8888-8888-8888-888888888888',
        artifactId: '99999999-9999-9999-9999-999999999999',
        format: 'lcov' as const,
        testId: 'test-a',
        bytes: reportText.lcov,
        changedStart: 2,
      },
      {
        runId: '77777777-7777-7777-7777-777777777777',
        head: 'd'.repeat(40),
        snapshotId: '88888888-8888-8888-8888-888888888888',
        artifactId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        format: 'cobertura-xml' as const,
        testId: 'test-b',
        bytes: reportText.cobertura,
        changedStart: 2,
      },
    ];
    const captured: Array<{ input: IngestInput; testId: string; request: ToolPackRequest }> = [];
    const execute = vi.fn(async (selection: { toolId: string }) => {
      const format = selection.toolId === 'coverage-lcov' ? 'lcov' : 'cobertura-xml';
      const invocation = invocations.find(
        (item) =>
          item.format === format &&
          !captured.some(
            (c) => c.testId === item.testId && c.request.binding.headSha === item.head,
          ),
      );
      if (!invocation) throw new Error('unexpected executor selection');
      return {
        status: 'succeeded' as const,
        report: new TextEncoder().encode(invocation.bytes),
        repositoryRoot: root,
      };
    });
    const ingest = vi.fn(async (input: IngestInput) => {
      const ordinal = captured.length;
      captured.push({
        input,
        testId: invocations[ordinal]!.testId,
        request: request(invocations[ordinal]!),
      });
      return {} as Awaited<ReturnType<EvidenceRuntime['ingest']>>;
    });

    for (const invocation of invocations)
      await runToolPackReport(request(invocation), { execute, ingest });

    expect(captured).toHaveLength(4);
    expect(captured.map(({ input }) => input.report?.kind)).toEqual([
      'coverage',
      'coverage',
      'coverage',
      'coverage',
    ]);
    const makeReports = (head: string): TestCoverageReport[] =>
      captured
        .filter(({ request: admitted }) => admitted.binding.headSha === head)
        .map(({ input, testId }) => {
          const report = input.report;
          if (!report || report.kind !== 'coverage')
            throw new Error('expected captured coverage input');
          return {
            binding: { repository: 'org/repo', head },
            testId,
            attribution: 'per-test',
            format: report.options.format,
            provenance: input.provenance,
            bytes: report.bytes,
            ...(report.options.repositoryRoot === undefined
              ? {}
              : { repositoryRoot: report.options.repositoryRoot }),
          };
        });
    const changes = (start: number) => [
      { path: 'src/a.ts', lines: [{ start, end: start + 3 }] },
      { path: 'src/only-b.ts', lines: [{ start: 1, end: 1 }] },
      { path: 'src/absent.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const firstHead = { repository: 'org/repo', head: 'c'.repeat(40) };
    const secondHead = { repository: 'org/repo', head: 'd'.repeat(40) };
    const firstMap = buildTestpilotLineMap(firstHead, changes(1), makeReports(firstHead.head));
    expect(firstMap.summary).toEqual({ changedLines: 6, coveredLines: 4 });
    const firstA = firstMap.files.find((file) => file.path === 'src/a.ts');
    expect(firstA?.covered).toEqual([
      { start: 1, end: 1, testIds: ['test-a'] },
      { start: 2, end: 2, testIds: ['test-a', 'test-b'] },
      { start: 3, end: 3, testIds: ['test-b'] },
    ]);
    expect(firstA?.reports[0]).toMatchObject({
      uncovered: [{ start: 3, end: 3 }],
      notInstrumented: [{ start: 4, end: 4 }],
    });
    expect(firstMap.files.find((file) => file.path === 'src/only-b.ts')?.reports[0]).toMatchObject({
      reported: false,
    });
    expect(
      firstMap.files
        .find((file) => file.path === 'src/absent.ts')
        ?.reports.every((item) => !item.reported),
    ).toBe(true);

    const secondMap = buildTestpilotLineMap(secondHead, changes(2), makeReports(secondHead.head));
    expect(secondMap.binding).toEqual(secondHead);
    expect(secondMap.summary).toEqual({ changedLines: 6, coveredLines: 3 });
    expect(secondMap.files.find((file) => file.path === 'src/a.ts')?.covered).toEqual([
      { start: 2, end: 2, testIds: ['test-a', 'test-b'] },
      { start: 3, end: 3, testIds: ['test-b'] },
    ]);

    const reports = makeReports(firstHead.head);
    expect(() =>
      buildTestpilotLineMap(firstHead, changes(1), [{ ...reports[0]!, binding: secondHead }]),
    ).toThrow();
    expect(() =>
      buildTestpilotLineMap(firstHead, changes(1), [
        { ...reports[0]!, attribution: 'aggregate' } as unknown as TestCoverageReport,
      ]),
    ).toThrow();
  });

  it('rejects absolute report paths outside the trusted checkout root', () => {
    const binding = { repository: 'org/repo', head: 'e'.repeat(40) };
    expect(() =>
      buildTestpilotLineMap(
        binding,
        [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
        [
          {
            binding,
            testId: 'test-a',
            attribution: 'per-test',
            format: 'lcov',
            provenance,
            bytes: new TextEncoder().encode('SF:/outside/src/a.ts\nDA:1,1\nend_of_record\n'),
            repositoryRoot: root,
          },
        ],
      ),
    ).toThrow();
  });
});
