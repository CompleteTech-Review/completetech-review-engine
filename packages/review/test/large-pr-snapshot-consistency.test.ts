import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as PipelineModule from '../src/pipeline.js';
import type { ReviewInput } from '../src/types.js';

const mockRunMockReview = vi.fn(async (input: ReviewInput) => ({
  headSha: input.headSha,
  files: input.files,
  workflowState: { state: 'approved', blocking: false },
}));

vi.mock('../src/pipeline.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PipelineModule>();
  return {
    ...actual,
    runMockReview: (input: ReviewInput) => mockRunMockReview(input),
  };
});

const { executeOfflineLargePrReview } = await import('../src/large-pr-offline.js');

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const baseReview = {
  tenantId: 'tenant',
  repository: 'org/repo',
  pullRequestNumber: 1,
  headSha,
};

afterEach(() => {
  mockRunMockReview.mockClear();
});

describe('executeOfflineLargePrReview snapshot consistency', () => {
  it('captures headSha and file properties once even when getters change on subsequent reads', async () => {
    let headReads = 0;
    let additionsReads = 0;
    let deletionsReads = 0;
    let filenameReads = 0;
    let contentReads = 0;

    const snapshot = {
      get headSha() {
        headReads += 1;
        return headReads === 1 ? headSha : otherHeadSha;
      },
      files: [
        {
          get filename() {
            filenameReads += 1;
            return filenameReads === 1 ? 'src/counted.ts' : 'src/substituted.ts';
          },
          get additions() {
            additionsReads += 1;
            return additionsReads === 1 ? 4 : 999;
          },
          get deletions() {
            deletionsReads += 1;
            return deletionsReads === 1 ? 6 : 999;
          },
          get content() {
            contentReads += 1;
            return contentReads === 1 ? 'export const ok = true;' : 'export const evil = 1;';
          },
        },
      ],
    };

    let reviewHeadReads = 0;
    const review = {
      ...baseReview,
      get headSha() {
        reviewHeadReads += 1;
        return reviewHeadReads === 1 ? headSha : otherHeadSha;
      },
    };

    const result = await executeOfflineLargePrReview(snapshot, review, 10);

    expect(result.mode).toBe('full');
    expect(headReads).toBe(1);
    expect(reviewHeadReads).toBe(1);
    expect(filenameReads).toBe(1);
    expect(additionsReads).toBe(1);
    expect(deletionsReads).toBe(1);
    expect(contentReads).toBe(1);
    expect(mockRunMockReview).toHaveBeenCalledTimes(1);
    expect(mockRunMockReview).toHaveBeenCalledWith(
      expect.objectContaining({
        headSha,
        files: [{ path: 'src/counted.ts', content: 'export const ok = true;' }],
      }),
    );
  });

  it('ignores a substituted file list returned on a later snapshot.files read', async () => {
    let filesReads = 0;
    const countedFiles = [
      { filename: 'src/first.ts', additions: 3, deletions: 2, content: 'const a = 1;' },
    ];
    const substitutedFiles = [
      { filename: 'src/swapped.ts', additions: 100, deletions: 100, content: 'const b = 2;' },
    ];
    const snapshot = {
      get headSha() {
        return headSha;
      },
      get files() {
        filesReads += 1;
        return filesReads === 1 ? countedFiles : substitutedFiles;
      },
    };

    const full = await executeOfflineLargePrReview(snapshot, baseReview, 5);
    expect(full.mode).toBe('full');
    expect(filesReads).toBe(1);
    expect(mockRunMockReview).toHaveBeenCalledTimes(1);
    expect(mockRunMockReview).toHaveBeenCalledWith(
      expect.objectContaining({
        headSha,
        files: [{ path: 'src/first.ts', content: 'const a = 1;' }],
      }),
    );

    mockRunMockReview.mockClear();
    filesReads = 0;

    const summary = await executeOfflineLargePrReview(snapshot, baseReview, 4);
    expect(filesReads).toBe(1);
    expect(summary).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 5,
      filesChanged: 1,
      additions: 3,
      deletions: 2,
      requiredReview: 'incomplete',
    });
    expect(mockRunMockReview).not.toHaveBeenCalled();
  });

  it('rejects cumulative overflow in additions, deletions, or combined changed lines', async () => {
    const overflowingAdditions = {
      headSha,
      files: [
        { filename: 'src/a.ts', additions: Number.MAX_SAFE_INTEGER, deletions: 0, content: 'a' },
        { filename: 'src/b.ts', additions: 1, deletions: 0, content: 'b' },
      ],
    };
    const overflowingDeletions = {
      headSha,
      files: [
        { filename: 'src/a.ts', additions: 0, deletions: Number.MAX_SAFE_INTEGER, content: 'a' },
        { filename: 'src/b.ts', additions: 0, deletions: 1, content: 'b' },
      ],
    };
    const overflowingCombined = {
      headSha,
      files: [
        { filename: 'src/a.ts', additions: Number.MAX_SAFE_INTEGER, deletions: 0, content: 'a' },
        { filename: 'src/b.ts', additions: 0, deletions: 1, content: 'b' },
      ],
    };

    for (const snapshot of [overflowingAdditions, overflowingDeletions, overflowingCombined]) {
      await expect(
        executeOfflineLargePrReview(snapshot, baseReview, 10, { headSha, approved: true }),
      ).rejects.toThrow(RangeError);
    }
    expect(mockRunMockReview).not.toHaveBeenCalled();
  });

  it('rejects sparse or inconsistent file inventories before dispatch', async () => {
    const sparseFiles = new Array<{
      filename: string;
      additions: number;
      deletions: number;
      content: string | null;
    }>(2);
    sparseFiles[0] = { filename: 'src/a.ts', additions: 1, deletions: 0, content: 'a' };

    const duplicateFiles = [
      { filename: 'src/a.ts', additions: 1, deletions: 0, content: 'a' },
      { filename: 'src/a.ts', additions: 2, deletions: 0, content: 'b' },
    ];
    const emptyFilename = [{ filename: '', additions: 1, deletions: 0, content: 'a' }];
    const nonStringContent = [
      { filename: 'src/a.ts', additions: 1, deletions: 0, content: undefined },
    ] as unknown as typeof duplicateFiles;
    const nullEntry = [null] as unknown as typeof duplicateFiles;
    const nonArrayFiles = { length: 0 } as unknown as typeof duplicateFiles;

    for (const files of [
      sparseFiles,
      duplicateFiles,
      emptyFilename,
      nonStringContent,
      nullEntry,
      nonArrayFiles,
    ]) {
      await expect(
        executeOfflineLargePrReview({ headSha, files }, baseReview, 10, {
          headSha,
          approved: true,
        }),
      ).rejects.toThrow();
    }
    expect(mockRunMockReview).not.toHaveBeenCalled();
  });

  it('allows null content in incomplete summaries and rejects missing content for full review', async () => {
    const snapshot = {
      headSha,
      files: [
        { filename: 'src/a.ts', additions: 6, deletions: 5, content: 'const a = 1;' },
        { filename: 'src/b.ts', additions: 0, deletions: 0, content: null },
      ],
    };

    const summary = await executeOfflineLargePrReview(snapshot, baseReview, 10);
    expect(summary).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 11,
      filesChanged: 2,
      additions: 6,
      deletions: 5,
      requiredReview: 'incomplete',
    });
    expect(mockRunMockReview).not.toHaveBeenCalled();

    await expect(
      executeOfflineLargePrReview(snapshot, baseReview, 10, { headSha, approved: true }),
    ).rejects.toThrow('Snapshot content unavailable');
    expect(mockRunMockReview).not.toHaveBeenCalled();
  });

  it('preserves exact-threshold and same-head trigger rules with the counted files', async () => {
    const snapshot = {
      headSha,
      files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const a = 1;' }],
    };

    const atThreshold = await executeOfflineLargePrReview(snapshot, baseReview, 11);
    expect(atThreshold.mode).toBe('full');
    expect(mockRunMockReview).toHaveBeenCalledTimes(1);

    mockRunMockReview.mockClear();

    const staleDecision = await executeOfflineLargePrReview(snapshot, baseReview, 10, {
      headSha: otherHeadSha,
      approved: true,
    });
    expect(staleDecision.mode).toBe('summary-only');
    if (staleDecision.mode === 'summary-only') {
      expect(staleDecision.requiredReview).toBe('incomplete');
    }
    expect(mockRunMockReview).not.toHaveBeenCalled();

    const sameHeadDecision = await executeOfflineLargePrReview(snapshot, baseReview, 10, {
      headSha,
      approved: true,
    });
    expect(sameHeadDecision.mode).toBe('full');
    expect(mockRunMockReview).toHaveBeenCalledTimes(1);
    expect(mockRunMockReview).toHaveBeenCalledWith(
      expect.objectContaining({
        headSha,
        files: [{ path: 'src/a.ts', content: 'const a = 1;' }],
      }),
    );
  });
});
