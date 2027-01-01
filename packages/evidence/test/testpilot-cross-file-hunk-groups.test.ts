import { describe, expect, it } from 'vitest';
import {
  buildTestpilotCrossFileHunkGroups,
  MAX_HUNK_GROUP_EDGES,
  MAX_HUNK_GROUP_HUNKS,
  MAX_HUNK_GROUP_TRANSITIVE_ASSOCIATIONS,
  MAX_HUNK_GROUP_TRAVERSAL_STEPS,
} from '../src/testpilot-cross-file-hunk-groups.js';
import type { TestpilotHunkFile } from '../src/testpilot-hunk-attribution.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

const lcovReport = (
  testId: string,
  content: string,
  reportBinding = binding,
): TestCoverageReport => ({
  binding: reportBinding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

const coberturaReport = (
  testId: string,
  classes: readonly { name: string; filename: string; lines: readonly [number, number][] }[],
  reportBinding = binding,
): TestCoverageReport => {
  const body = classes
    .map(
      (cls) =>
        `<class name="${cls.name}" filename="${cls.filename}"><lines>${cls.lines
          .map(([line, hits]) => `<line number="${line}" hits="${hits}"/>`)
          .join('')}</lines></class>`,
    )
    .join('');
  const xml = `<?xml version="1.0"?><coverage><packages><package name="pkg"><classes>${body}</classes></package></packages></coverage>`;
  return {
    binding: reportBinding,
    testId,
    attribution: 'per-test',
    format: 'cobertura-xml',
    provenance,
    bytes: Buffer.from(xml),
  };
};

describe('TestPilot cross-file hunk groups', () => {
  it('groups two files bridged by a single shared test without inventing transitive tests', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/b.ts', hunks: [{ id: 'h-b', start: 10, end: 11 }] },
      { path: 'src/a.ts', hunks: [{ id: 'h-a', start: 1, end: 2 }] },
    ];
    const reports = [
      lcovReport(
        'test-bridge',
        'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\nSF:src/b.ts\nDA:10,1\nend_of_record\n',
      ),
    ];

    const result = buildTestpilotCrossFileHunkGroups(binding, changes, reports);

    expect(result).toEqual({
      binding,
      summary: {
        changedLines: 4,
        coveredLines: 3,
        totalHunks: 2,
        supportedHunks: 2,
        unsupportedHunks: 0,
        groups: 1,
        crossFileGroups: 1,
        singleFileGroups: 0,
        directEdges: 2,
      },
      groups: [
        {
          id: 'group-1',
          crossFile: true,
          filePaths: ['src/a.ts', 'src/b.ts'],
          testIds: ['test-bridge'],
          members: [
            {
              path: 'src/a.ts',
              id: 'h-a',
              start: 1,
              end: 2,
              coveredLines: 2,
              changedLines: 2,
              directTestIds: ['test-bridge'],
              transitiveTestIds: [],
            },
            {
              path: 'src/b.ts',
              id: 'h-b',
              start: 10,
              end: 11,
              coveredLines: 1,
              changedLines: 2,
              directTestIds: ['test-bridge'],
              transitiveTestIds: [],
            },
          ],
        },
      ],
      unsupportedHunks: [],
    });
  });

  it('connects a three-file chain when no single test spans the whole component', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/c.ts', hunks: [{ id: 'c1', start: 1, end: 2 }] },
      { path: 'src/a.ts', hunks: [{ id: 'a1', start: 1, end: 2 }] },
      { path: 'src/b.ts', hunks: [{ id: 'b1', start: 1, end: 2 }] },
    ];
    const reports = [
      lcovReport('t2', 'SF:src/b.ts\nDA:2,1\nend_of_record\nSF:src/c.ts\nDA:1,1\nend_of_record\n'),
      lcovReport('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\nSF:src/b.ts\nDA:1,1\nend_of_record\n'),
    ];

    const result = buildTestpilotCrossFileHunkGroups(binding, changes, reports);

    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 4,
      totalHunks: 3,
      supportedHunks: 3,
      unsupportedHunks: 0,
      groups: 1,
      crossFileGroups: 1,
      singleFileGroups: 0,
      directEdges: 4,
    });
    expect(result.groups).toEqual([
      {
        id: 'group-1',
        crossFile: true,
        filePaths: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        testIds: ['t1', 't2'],
        members: [
          {
            path: 'src/a.ts',
            id: 'a1',
            start: 1,
            end: 2,
            coveredLines: 1,
            changedLines: 2,
            directTestIds: ['t1'],
            transitiveTestIds: ['t2'],
          },
          {
            path: 'src/b.ts',
            id: 'b1',
            start: 1,
            end: 2,
            coveredLines: 2,
            changedLines: 2,
            directTestIds: ['t1', 't2'],
            transitiveTestIds: [],
          },
          {
            path: 'src/c.ts',
            id: 'c1',
            start: 1,
            end: 2,
            coveredLines: 1,
            changedLines: 2,
            directTestIds: ['t2'],
            transitiveTestIds: ['t1'],
          },
        ],
      },
    ]);
  });

  it('keeps unsupported hunks separate from isolated covered single-file groups', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'uncovered-a', start: 20, end: 22 },
          { id: 'covered-only', start: 1, end: 3 },
        ],
      },
      { path: 'src/b.ts', hunks: [{ id: 'uncovered-b', start: 5, end: 6 }] },
    ];
    const reports = [lcovReport('solo', 'SF:src/a.ts\nDA:2,1\nDA:20,0\nend_of_record\n')];

    const result = buildTestpilotCrossFileHunkGroups(binding, changes, reports);

    expect(result.summary).toEqual({
      changedLines: 8,
      coveredLines: 1,
      totalHunks: 3,
      supportedHunks: 1,
      unsupportedHunks: 2,
      groups: 1,
      crossFileGroups: 0,
      singleFileGroups: 1,
      directEdges: 1,
    });
    expect(result.groups).toEqual([
      {
        id: 'group-1',
        crossFile: false,
        filePaths: ['src/a.ts'],
        testIds: ['solo'],
        members: [
          {
            path: 'src/a.ts',
            id: 'covered-only',
            start: 1,
            end: 3,
            coveredLines: 1,
            changedLines: 3,
            directTestIds: ['solo'],
            transitiveTestIds: [],
          },
        ],
      },
    ]);
    expect(result.unsupportedHunks).toEqual([
      {
        path: 'src/a.ts',
        id: 'uncovered-a',
        start: 20,
        end: 22,
        coveredLines: 0,
        changedLines: 3,
      },
      {
        path: 'src/b.ts',
        id: 'uncovered-b',
        start: 5,
        end: 6,
        coveredLines: 0,
        changedLines: 2,
      },
    ]);
  });

  it('keeps repeated local hunk IDs distinct across different files', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] },
      { path: 'src/b.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] },
      { path: 'src/c.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] },
    ];
    const reports = [
      lcovReport(
        't-ab',
        'SF:src/a.ts\nDA:1,1\nend_of_record\nSF:src/b.ts\nDA:1,1\nend_of_record\n',
      ),
      lcovReport('t-c', 'SF:src/c.ts\nDA:1,1\nend_of_record\n'),
    ];

    const result = buildTestpilotCrossFileHunkGroups(binding, changes, reports);

    expect(result.summary.groups).toBe(2);
    expect(result.summary.crossFileGroups).toBe(1);
    expect(result.summary.singleFileGroups).toBe(1);
    expect(result.groups.map((group) => group.filePaths)).toEqual([
      ['src/a.ts', 'src/b.ts'],
      ['src/c.ts'],
    ]);
    expect(result.groups[0]!.members.map((member) => `${member.path}#${member.id}`)).toEqual([
      'src/a.ts#h1',
      'src/b.ts#h1',
    ]);
    expect(result.groups[1]!.members.map((member) => `${member.path}#${member.id}`)).toEqual([
      'src/c.ts#h1',
    ]);
  });

  it('handles sparse coverage and zero reports without fabricating connections', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/sparse.ts', hunks: [{ id: 's1', start: 1, end: 10 }] },
      { path: 'src/unreported.ts', hunks: [{ id: 'u1', start: 1, end: 5 }] },
    ];

    const empty = buildTestpilotCrossFileHunkGroups(binding, changes, []);
    expect(empty.groups).toEqual([]);
    expect(empty.summary).toEqual({
      changedLines: 15,
      coveredLines: 0,
      totalHunks: 2,
      supportedHunks: 0,
      unsupportedHunks: 2,
      groups: 0,
      crossFileGroups: 0,
      singleFileGroups: 0,
      directEdges: 0,
    });

    const sparse = buildTestpilotCrossFileHunkGroups(binding, changes, [
      lcovReport('t-sparse', 'SF:src/sparse.ts\nDA:4,1\nDA:7,0\nend_of_record\n'),
    ]);
    expect(sparse.groups).toHaveLength(1);
    expect(sparse.groups[0]!.members[0]).toMatchObject({
      path: 'src/sparse.ts',
      coveredLines: 1,
      changedLines: 10,
      directTestIds: ['t-sparse'],
      transitiveTestIds: [],
    });
    expect(sparse.unsupportedHunks).toEqual([
      {
        path: 'src/unreported.ts',
        id: 'u1',
        start: 1,
        end: 5,
        coveredLines: 0,
        changedLines: 5,
      },
    ]);
  });

  it('produces identical output for reordered LCOV and Cobertura inputs', () => {
    const changesA: TestpilotHunkFile[] = [
      {
        path: 'src/alpha.ts',
        hunks: [
          { id: 'h1', start: 1, end: 3 },
          { id: 'h2', start: 10, end: 12 },
        ],
      },
      { path: 'src/beta.ts', hunks: [{ id: 'h1', start: 1, end: 3 }] },
      { path: 'src/gamma.ts', hunks: [{ id: 'h1', start: 1, end: 3 }] },
    ];
    const changesB: TestpilotHunkFile[] = [
      { path: 'src/gamma.ts', hunks: [{ id: 'h1', start: 1, end: 3 }] },
      { path: 'src/beta.ts', hunks: [{ id: 'h1', start: 1, end: 3 }] },
      {
        path: 'src/alpha.ts',
        hunks: [
          { id: 'h2', start: 10, end: 12 },
          { id: 'h1', start: 1, end: 3 },
        ],
      },
    ];

    const reportsA = [
      lcovReport(
        'lcov-t1',
        'SF:src/alpha.ts\nDA:1,1\nend_of_record\nSF:src/beta.ts\nDA:2,1\nend_of_record\n',
      ),
      coberturaReport('cob-t2', [
        { name: 'beta', filename: 'src/beta.ts', lines: [[3, 1]] },
        { name: 'gamma', filename: 'src/gamma.ts', lines: [[1, 1]] },
      ]),
    ];
    const reportsB = [
      coberturaReport('cob-t2', [
        { name: 'gamma', filename: 'src/gamma.ts', lines: [[1, 1]] },
        { name: 'beta', filename: 'src/beta.ts', lines: [[3, 1]] },
      ]),
      lcovReport(
        'lcov-t1',
        'SF:src/beta.ts\nDA:2,1\nend_of_record\nSF:src/alpha.ts\nDA:1,1\nend_of_record\n',
      ),
    ];

    const first = buildTestpilotCrossFileHunkGroups(binding, changesA, reportsA);
    const second = buildTestpilotCrossFileHunkGroups(binding, changesB, reportsB);

    expect(second).toEqual(first);
    expect(first.summary.crossFileGroups).toBe(1);
    expect(first.groups[0]!.filePaths).toEqual(['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']);
    expect(first.unsupportedHunks.map((h) => `${h.path}#${h.id}`)).toEqual(['src/alpha.ts#h2']);
  });

  it('rejects reports bound to a different head or repository', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 1 }] },
    ];

    expect(() =>
      buildTestpilotCrossFileHunkGroups(binding, changes, [
        lcovReport('wrong-head', 'SF:src/a.ts\nDA:1,1\nend_of_record\n', {
          ...binding,
          head: 'b'.repeat(40),
        }),
      ]),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      buildTestpilotCrossFileHunkGroups(binding, changes, [
        coberturaReport('wrong-repo', [{ name: 'a', filename: 'src/a.ts', lines: [[1, 1]] }], {
          ...binding,
          repository: 'other/repo',
        }),
      ]),
    ).toThrow(TestpilotBindingMismatchError);
  });

  it('propagates hunk validation errors from buildTestpilotHunkAttribution', () => {
    expect(() =>
      buildTestpilotCrossFileHunkGroups(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'dup', start: 1, end: 2 },
              { id: 'dup', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });

  it('does not emit pass/fail outcomes, skip recommendations, or evidence levels', () => {
    const result = buildTestpilotCrossFileHunkGroups(
      binding,
      [{ path: 'src/a.ts', hunks: [{ id: 'h1', start: 1, end: 2 }] }],
      [lcovReport('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n')],
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/evidenceLevel|passed|failed|skip|verdict/i);
    expect(MAX_HUNK_GROUP_HUNKS).toBe(100_000);
    expect(MAX_HUNK_GROUP_EDGES).toBe(100_000);
    expect(MAX_HUNK_GROUP_TRAVERSAL_STEPS).toBe(400_000);
    expect(MAX_HUNK_GROUP_TRANSITIVE_ASSOCIATIONS).toBe(100_000);
  });
});
