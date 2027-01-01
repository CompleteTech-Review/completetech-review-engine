import { describe, expect, it } from 'vitest';
import type { TestpilotHunkFile } from '../src/testpilot-hunk-attribution.js';
import {
  buildTestpilotHunkCheckSelection,
  type TestpilotCheckInventory,
  type TestpilotCheckLinks,
} from '../src/testpilot-hunk-check-selection.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const staleHeadBinding = { repository: 'org/repo', head: 'b'.repeat(40) };
const otherRepoBinding = { repository: 'org/other', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

describe('TestPilot hunk check selection', () => {
  it('distinguishes passing, failing, pending, unlinked, unknown, and uncovered hunks', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/app.ts',
        hunks: [
          { id: 'h-pass', start: 1, end: 2 },
          { id: 'h-fail', start: 10, end: 11 },
          { id: 'h-pend', start: 20, end: 21 },
          { id: 'h-unlink', start: 30, end: 31 },
          { id: 'h-neutral', start: 40, end: 41 },
          { id: 'h-empty', start: 50, end: 51 },
        ],
      },
    ];
    const reports = [
      report('t-pass', 'SF:src/app.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('t-fail', 'SF:src/app.ts\nDA:10,1\nDA:11,1\nend_of_record\n'),
      report('t-pend', 'SF:src/app.ts\nDA:20,1\nDA:21,1\nend_of_record\n'),
      report('t-unlink', 'SF:src/app.ts\nDA:30,1\nDA:31,1\nend_of_record\n'),
      report('t-neutral', 'SF:src/app.ts\nDA:40,1\nDA:41,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-pass', checkRunId: 1, appId: 100 },
        { testId: 't-fail', checkRunId: 2, appId: 100 },
        { testId: 't-pend', checkRunId: 3, appId: 100 },
        { testId: 't-neutral', checkRunId: 4, appId: 100 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 1, appId: 100, status: 'completed', conclusion: 'success' },
        { id: 2, appId: 100, status: 'completed', conclusion: 'failure' },
        { id: 3, appId: 100, status: 'in_progress', conclusion: null },
        { id: 4, appId: 100, status: 'completed', conclusion: 'neutral' },
      ],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.binding).toEqual(binding);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.contextual).toBe(true);
    expect(result.executesTests).toBe(false);
    expect(result.infersReproduction).toBe(false);
    expect(result.inventoryComplete).toBe(true);
    expect(result.summary).toEqual({
      changedLines: 12,
      coveredLines: 10,
      passingCoveredLines: 2,
      unpassedLines: 10,
      hunks: 6,
      passingHunks: 1,
      partialPassingHunks: 0,
      failingOnlyHunks: 1,
      pendingOnlyHunks: 1,
      unlinkedOnlyHunks: 1,
      unknownHunks: 1,
      uncoveredHunks: 1,
    });

    const hunks = result.files[0]!.hunks;
    expect(hunks.map((h) => [h.id, h.status, h.passingCoveredLines, h.unpassedLineRanges])).toEqual(
      [
        ['h-pass', 'passing', 2, []],
        ['h-fail', 'failing_only', 0, [{ start: 10, end: 11 }]],
        ['h-pend', 'pending_only', 0, [{ start: 20, end: 21 }]],
        ['h-unlink', 'unlinked_only', 0, [{ start: 30, end: 31 }]],
        ['h-neutral', 'unknown', 0, [{ start: 40, end: 41 }]],
        ['h-empty', 'uncovered', 0, [{ start: 50, end: 51 }]],
      ],
    );
  });

  it('does not let one passing test touching part of a hunk clear the entire hunk', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/calc.ts',
        hunks: [
          { id: 'middle-hit', start: 1, end: 5 },
          { id: 'union-pass', start: 10, end: 13 },
        ],
      },
    ];
    const reports = [
      report('t-mid', 'SF:src/calc.ts\nDA:3,1\nDA:10,1\nDA:11,1\nend_of_record\n'),
      report('t-rest', 'SF:src/calc.ts\nDA:12,1\nDA:13,1\nend_of_record\n'),
      report('t-fail-edge', 'SF:src/calc.ts\nDA:1,1\nDA:2,1\nDA:4,1\nDA:5,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-mid', checkRunId: 10, appId: 1 },
        { testId: 't-rest', checkRunId: 11, appId: 1 },
        { testId: 't-fail-edge', checkRunId: 12, appId: 1 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 10, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 11, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 12, appId: 1, status: 'completed', conclusion: 'failure' },
      ],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.files[0]!.hunks[0]).toMatchObject({
      id: 'middle-hit',
      status: 'partial_passing',
      coveredLines: 5,
      passingCoveredLines: 1,
      unpassedLineRanges: [
        { start: 1, end: 2 },
        { start: 4, end: 5 },
      ],
      passingTestIds: ['t-mid'],
      failingTestIds: ['t-fail-edge'],
    });
    expect(result.files[0]!.hunks[1]).toMatchObject({
      id: 'union-pass',
      status: 'passing',
      coveredLines: 4,
      passingCoveredLines: 4,
      unpassedLineRanges: [],
      passingTestIds: ['t-mid', 't-rest'],
    });
  });

  it('handles overlapping partial reports, shared checks, and appId scoping', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/shared.ts',
        hunks: [
          { id: 'h-overlap', start: 1, end: 4 },
          { id: 'h-app-scope', start: 10, end: 11 },
        ],
      },
    ];
    const reports = [
      report('t-pass-a', 'SF:src/shared.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('t-pass-b', 'SF:src/shared.ts\nDA:2,1\nDA:3,1\nend_of_record\n'),
      report('t-pend', 'SF:src/shared.ts\nDA:3,1\nDA:4,1\nend_of_record\n'),
      report('t-app-2', 'SF:src/shared.ts\nDA:10,1\nDA:11,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-pass-a', checkRunId: 50, appId: 1 },
        { testId: 't-pass-b', checkRunId: 50, appId: 1 },
        { testId: 't-pend', checkRunId: 51, appId: 1 },
        { testId: 't-app-2', checkRunId: 50, appId: 2 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 50, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 50, appId: 2, status: 'completed', conclusion: 'failure' },
        { id: 51, appId: 1, status: 'queued', conclusion: null },
      ],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.files[0]!.hunks[0]).toMatchObject({
      id: 'h-overlap',
      status: 'partial_passing',
      passingCoveredLines: 3,
      unpassedLineRanges: [{ start: 4, end: 4 }],
      passingTestIds: ['t-pass-a', 't-pass-b'],
      pendingTestIds: ['t-pend'],
    });
    expect(result.files[0]!.hunks[1]).toMatchObject({
      id: 'h-app-scope',
      status: 'failing_only',
      passingCoveredLines: 0,
      unpassedLineRanges: [{ start: 10, end: 11 }],
      failingTestIds: ['t-app-2'],
    });
  });

  it('tracks unobserved files separately without clearing lines', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'ha', start: 1, end: 2 }] },
      { path: 'src/b.ts', hunks: [{ id: 'hb', start: 1, end: 2 }] },
    ];
    const reports = [
      report('t-a-only', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('t-b-only', 'SF:src/b.ts\nDA:1,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-a-only', checkRunId: 1, appId: 1 },
        { testId: 't-b-only', checkRunId: 2, appId: 1 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 1, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 2, appId: 1, status: 'completed', conclusion: 'success' },
      ],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.files[0]).toMatchObject({
      path: 'src/a.ts',
      unobservedTestIds: ['t-b-only'],
    });
    expect(result.files[0]!.hunks[0]).toMatchObject({
      status: 'passing',
      unpassedLineRanges: [],
    });
    expect(result.files[1]).toMatchObject({
      path: 'src/b.ts',
      unobservedTestIds: ['t-a-only'],
    });
    expect(result.files[1]!.hunks[0]).toMatchObject({
      status: 'partial_passing',
      passingCoveredLines: 1,
      unpassedLineRanges: [{ start: 2, end: 2 }],
    });
  });

  it('preserves unknown outcomes when check inventory is incomplete', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'h-missing-run', start: 1, end: 2 },
          { id: 'h-known-pass', start: 5, end: 6 },
          { id: 'h-no-link', start: 10, end: 11 },
        ],
      },
    ];
    const reports = [
      report('t-missing', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('t-known', 'SF:src/a.ts\nDA:5,1\nDA:6,1\nend_of_record\n'),
      report('t-nolink', 'SF:src/a.ts\nDA:10,1\nDA:11,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-missing', checkRunId: 99, appId: 1 },
        { testId: 't-known', checkRunId: 1, appId: 1 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: false,
      runs: [{ id: 1, appId: 1, status: 'completed', conclusion: 'success' }],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.inventoryComplete).toBe(false);
    expect(result.files[0]!.hunks[0]).toMatchObject({
      id: 'h-missing-run',
      status: 'unknown',
      passingCoveredLines: 0,
      unpassedLineRanges: [{ start: 1, end: 2 }],
      unknownTestIds: ['t-missing'],
      tests: [
        {
          testId: 't-missing',
          checkRunId: 99,
          appId: 1,
          outcome: 'unknown',
          linkStatus: 'missing_from_inventory',
        },
      ],
    });
    expect(result.files[0]!.hunks[1]).toMatchObject({
      id: 'h-known-pass',
      status: 'passing',
      passingCoveredLines: 2,
      unpassedLineRanges: [],
    });
    expect(result.files[0]!.hunks[2]).toMatchObject({
      id: 'h-no-link',
      status: 'unlinked_only',
      unlinkedTestIds: ['t-nolink'],
    });
  });

  it('deduplicates identical assignments and refuses conflicting link assignments', () => {
    const changes: TestpilotHunkFile[] = [
      {
        path: 'src/dup.ts',
        hunks: [
          { id: 'h-same', start: 1, end: 2 },
          { id: 'h-conflict', start: 5, end: 6 },
        ],
      },
    ];
    const reports = [
      report('t-same', 'SF:src/dup.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      report('t-conflict', 'SF:src/dup.ts\nDA:5,1\nDA:6,1\nend_of_record\n'),
    ];
    const checkLinks: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't-same', checkRunId: 1, appId: 1 },
        { testId: 't-same', checkRunId: 1, appId: 1 },
        { testId: 't-conflict', checkRunId: 1, appId: 1 },
        { testId: 't-conflict', checkRunId: 2, appId: 1 },
      ],
    };
    const checkInventory: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 1, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 1, appId: 1, status: 'completed', conclusion: 'success' },
        { id: 2, appId: 1, status: 'completed', conclusion: 'failure' },
      ],
    };

    const result = buildTestpilotHunkCheckSelection(
      binding,
      changes,
      reports,
      checkLinks,
      checkInventory,
    );

    expect(result.files[0]!.hunks[0]).toMatchObject({
      id: 'h-same',
      status: 'passing',
      passingCoveredLines: 2,
      unpassedLineRanges: [],
    });
    expect(result.files[0]!.hunks[1]).toMatchObject({
      id: 'h-conflict',
      status: 'unlinked_only',
      passingCoveredLines: 0,
      unpassedLineRanges: [{ start: 5, end: 6 }],
      unlinkedTestIds: ['t-conflict'],
      tests: [
        {
          testId: 't-conflict',
          checkRunId: null,
          appId: null,
          outcome: 'unknown',
          linkStatus: 'conflicted',
        },
      ],
    });
  });

  it('rejects conflicting duplicate check runs for the same id and appId', () => {
    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] }],
        [],
        { binding, links: [] },
        {
          binding,
          complete: true,
          runs: [
            { id: 1, appId: 1, status: 'completed', conclusion: 'success' },
            { id: 1, appId: 1, status: 'completed', conclusion: 'failure' },
          ],
        },
      ),
    ).toThrow('invalid_input');
  });

  it('is invariant to reordered files, hunks, reports, links, and runs', () => {
    const changesA: TestpilotHunkFile[] = [
      {
        path: 'src/b.ts',
        hunks: [
          { id: 'b2', start: 5, end: 6 },
          { id: 'b1', start: 1, end: 2 },
        ],
      },
      { path: 'src/a.ts', hunks: [{ id: 'a1', start: 1, end: 3 }] },
    ];
    const changesB: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'a1', start: 1, end: 3 }] },
      {
        path: 'src/b.ts',
        hunks: [
          { id: 'b1', start: 1, end: 2 },
          { id: 'b2', start: 5, end: 6 },
        ],
      },
    ];
    const reportsA = [
      report('t2', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record\n'),
      report('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\nSF:src/b.ts\nDA:1,1\nend_of_record\n'),
    ];
    const reportsB = [reportsA[1]!, reportsA[0]!];
    const linksA: TestpilotCheckLinks = {
      binding,
      links: [
        { testId: 't2', checkRunId: 2, appId: 1 },
        { testId: 't1', checkRunId: 1, appId: 1 },
      ],
    };
    const linksB: TestpilotCheckLinks = { binding, links: [linksA.links[1]!, linksA.links[0]!] };
    const invA: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [
        { id: 2, appId: 1, status: 'completed', conclusion: 'failure' },
        { id: 1, appId: 1, status: 'completed', conclusion: 'success' },
      ],
    };
    const invB: TestpilotCheckInventory = {
      binding,
      complete: true,
      runs: [invA.runs[1]!, invA.runs[0]!],
    };

    const outA = buildTestpilotHunkCheckSelection(binding, changesA, reportsA, linksA, invA);
    const outB = buildTestpilotHunkCheckSelection(binding, changesB, reportsB, linksB, invB);
    expect(outA).toEqual(outB);
  });

  it('rejects stale heads and repository mismatches across reports, links, and inventory', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] },
    ];
    const validReports = [report('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n')];
    const validLinks: TestpilotCheckLinks = { binding, links: [] };
    const validInv: TestpilotCheckInventory = { binding, complete: true, runs: [] };

    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        changes,
        [{ ...validReports[0]!, binding: staleHeadBinding }],
        validLinks,
        validInv,
      ),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        changes,
        validReports,
        { binding: staleHeadBinding, links: [] },
        validInv,
      ),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      buildTestpilotHunkCheckSelection(binding, changes, validReports, validLinks, {
        binding: otherRepoBinding,
        complete: true,
        runs: [],
      }),
    ).toThrow(TestpilotBindingMismatchError);
  });

  it('rejects malformed link and inventory payloads and sparse arrays', () => {
    const changes: TestpilotHunkFile[] = [
      { path: 'src/a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] },
    ];
    const sparseLinks: TestpilotCheckLinks['links'][number][] = [];
    sparseLinks.length = 1;

    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        changes,
        [],
        { binding, links: sparseLinks },
        { binding, complete: true, runs: [] },
      ),
    ).toThrow('invalid_input');

    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        changes,
        [],
        { binding, links: [{ testId: 't1', checkRunId: 0, appId: 1 }] },
        { binding, complete: true, runs: [] },
      ),
    ).toThrow('invalid_input');

    expect(() =>
      buildTestpilotHunkCheckSelection(
        binding,
        changes,
        [],
        { binding, links: [] },
        {
          binding,
          complete: 'yes' as unknown as boolean,
          runs: [],
        },
      ),
    ).toThrow('invalid_input');
  });
});
