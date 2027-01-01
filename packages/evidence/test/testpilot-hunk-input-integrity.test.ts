import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

describe('TestPilot hunk input integrity', () => {
  it('captures changing file and hunk getters once and reconciles using captured ranges', () => {
    let pathReads = 0;
    let idReads = 0;
    let startReads = 0;
    let endReads = 0;
    const firstHunk = {
      get id() {
        idReads++;
        return idReads === 1 ? 'captured' : 'next';
      },
      get start() {
        startReads++;
        return startReads === 1 ? 1 : 50;
      },
      get end() {
        endReads++;
        return endReads === 1 ? 2 : 60;
      },
    };
    const nextHunk = {
      id: 'next',
      start: 3,
      end: 4,
    };
    const file = {
      get path() {
        pathReads++;
        return pathReads === 1 ? 'src/a.ts' : 'src/elsewhere.ts';
      },
      hunks: [firstHunk, nextHunk],
    };
    const reports = [
      report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n'),
    ];

    const result = buildTestpilotHunkAttribution(binding, [file], reports);
    const lineMap = buildTestpilotLineMap(
      binding,
      [
        {
          path: 'src/a.ts',
          lines: [
            { start: 1, end: 2 },
            { start: 3, end: 4 },
          ],
        },
      ],
      reports,
    );

    expect({ pathReads, idReads, startReads, endReads }).toEqual({
      pathReads: 1,
      idReads: 1,
      startReads: 1,
      endReads: 1,
    });
    expect(result.files[0]?.hunks).toEqual([
      {
        id: 'captured',
        start: 1,
        end: 2,
        testIds: ['test-a'],
        coveredLines: 2,
        changedLines: 2,
      },
      {
        id: 'next',
        start: 3,
        end: 4,
        testIds: ['test-a'],
        coveredLines: 2,
        changedLines: 2,
      },
    ]);
    expect(result.summary).toEqual(lineMap.summary);
  });

  it('rejects sparse file and hunk inventories', () => {
    const sparseFiles = new Array<{
      path: string;
      hunks: { id: string; start: number; end: number }[];
    }>(1);
    const sparseHunks = new Array<{ id: string; start: number; end: number }>(1);

    expect(() => buildTestpilotHunkAttribution(binding, sparseFiles, [])).toThrow(
      'invalid_changed_lines',
    );
    expect(() =>
      buildTestpilotHunkAttribution(binding, [{ path: 'src/a.ts', hunks: sparseHunks }], []),
    ).toThrow('invalid_changed_lines');
  });

  it('rejects invalid and overlapping captured ranges while allowing IDs in separate files', () => {
    expect(() =>
      buildTestpilotHunkAttribution(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'bad', start: 0, end: 1 }] }],
        [],
      ),
    ).toThrow('invalid_changed_lines');
    expect(() =>
      buildTestpilotHunkAttribution(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'first', start: 1, end: 3 },
              { id: 'second', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');

    const result = buildTestpilotHunkAttribution(
      binding,
      [
        { path: 'src/a.ts', hunks: [{ id: 'same', start: 1, end: 2 }] },
        { path: 'src/b.ts', hunks: [{ id: 'same', start: 1, end: 2 }] },
      ],
      [
        report(
          'test-a',
          'SF:src/a.ts\nDA:1,1\nend_of_record\nSF:src/b.ts\nDA:2,1\nend_of_record\n',
        ),
      ],
    );
    expect(result.summary).toEqual({ changedLines: 4, coveredLines: 2 });
    expect(
      result.files.map(({ path, hunks }) => [path, hunks[0]?.testIds, hunks[0]?.coveredLines]),
    ).toEqual([
      ['src/a.ts', ['test-a'], 1],
      ['src/b.ts', ['test-a'], 1],
    ]);
  });
});
