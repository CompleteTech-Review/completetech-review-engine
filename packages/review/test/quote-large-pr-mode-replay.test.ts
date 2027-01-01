import { calculateSnapshotReviewUnitsV1, presentReviewQuote } from '@ctr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PipelineModule from '../src/pipeline.js';
import type { ReviewInput } from '../src/types.js';

const mockRunMockReview = vi.fn(async (input: ReviewInput) => ({
  headSha: input.headSha,
  files: input.files,
  workflowState: { state: 'approved', blocking: false },
}));

vi.mock('../src/pipeline.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PipelineModule>();
  return { ...actual, runMockReview: (input: ReviewInput) => mockRunMockReview(input) };
});

const { executeOfflineLargePrReview } = await import('../src/large-pr-offline.js');

const headSha = 'a'.repeat(40);
const staleHeadSha = 'b'.repeat(40);
const review = { tenantId: 'tenant', repository: 'org/repo', pullRequestNumber: 42, headSha };
const automaticLimit = 10;

beforeEach(() => {
  mockRunMockReview.mockClear();
});

function quoteFor(
  files: readonly { additions: number; deletions: number }[],
  presetDepthFactor: number,
) {
  const estimate = calculateSnapshotReviewUnitsV1(files, presetDepthFactor);
  return { estimate, output: presentReviewQuote(estimate, automaticLimit) };
}

describe('review quote and offline large-PR mode replay', () => {
  it('quotes the same inventory used by execution while depth changes units, not size mode', async () => {
    const files = [
      { filename: 'src/a.ts', additions: 6, deletions: 2, content: 'const a = 1;' },
      { filename: 'src/b.ts', additions: 1, deletions: 1, content: 'const b = 2;' },
    ];
    const inventory = files.map(({ additions, deletions }) => ({ additions, deletions }));

    const shallow = quoteFor(inventory, 1);
    const deep = quoteFor(inventory, 4);
    expect(shallow.estimate.reviewUnits).toBe(10);
    expect(deep.estimate.reviewUnits).toBe(40);
    expect(shallow.output.summary).toContain('10 changed lines');
    expect(deep.output.summary).toContain('10 changed lines');
    expect(shallow.output.summary).toContain('within the automatic review size limit');
    expect(deep.output.summary).toContain('within the automatic review size limit');

    const result = await executeOfflineLargePrReview({ headSha, files }, review, automaticLimit);
    expect(result.mode).toBe('full');
    expect(mockRunMockReview).toHaveBeenCalledOnce();
    expect(mockRunMockReview).toHaveBeenCalledWith(
      expect.objectContaining({
        headSha,
        files: files.map(({ filename, content }) => ({ path: filename, content })),
      }),
    );
  });

  it('uses aggregate additions plus deletions at the threshold across different file partitions', async () => {
    const atLimit = [
      { filename: 'src/a.ts', additions: 4, deletions: 1, content: 'a' },
      { filename: 'src/b.ts', additions: 2, deletions: 3, content: 'b' },
    ];
    const aboveLimit = [
      { filename: 'src/a.ts', additions: 1, deletions: 0, content: 'a' },
      { filename: 'src/b.ts', additions: 3, deletions: 4, content: 'b' },
      { filename: 'src/c.ts', additions: 2, deletions: 1, content: 'c' },
    ];

    const atQuote = quoteFor(atLimit, 2);
    const aboveQuote = quoteFor(aboveLimit, 2);
    expect(atQuote.estimate).toMatchObject({ additions: 6, deletions: 4, reviewUnits: 20 });
    expect(atQuote.output.summary).toContain('within the automatic review size limit');
    expect(aboveQuote.estimate).toMatchObject({ additions: 6, deletions: 5, reviewUnits: 22 });
    expect(aboveQuote.output.summary).toContain('explicit trigger is required');

    const atResult = await executeOfflineLargePrReview(
      { headSha, files: atLimit },
      review,
      automaticLimit,
    );
    expect(atResult.mode).toBe('full');
    mockRunMockReview.mockClear();
    const aboveResult = await executeOfflineLargePrReview(
      { headSha, files: aboveLimit },
      review,
      automaticLimit,
    );
    expect(aboveResult).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 11,
      filesChanged: 3,
      additions: 6,
      deletions: 5,
      requiredReview: 'incomplete',
    });
    expect(mockRunMockReview).not.toHaveBeenCalled();
  });

  it('keeps a large factor alone from triggering the size warning and recalculates a smaller push', async () => {
    const sameLinesHighFactor = quoteFor([{ additions: 3, deletions: 2 }], 9);
    expect(sameLinesHighFactor.estimate.reviewUnits).toBe(45);
    expect(sameLinesHighFactor.output.summary).toContain('5 changed lines');
    expect(sameLinesHighFactor.output.summary).toContain('within the automatic review size limit');

    const priorPush = [
      { additions: 7, deletions: 4 },
      { additions: 2, deletions: 1 },
    ];
    const smallerPush = [{ additions: 2, deletions: 1 }];
    const before = quoteFor(priorPush, 3);
    const after = quoteFor(smallerPush, 3);
    expect(before.estimate).toMatchObject({ additions: 9, deletions: 5, reviewUnits: 42 });
    expect(after.estimate).toMatchObject({ additions: 2, deletions: 1, reviewUnits: 9 });
    expect(after.output.summary).toContain('3 changed lines');
    expect(after.output.summary).toContain('within the automatic review size limit');
  });

  it('keeps oversized summaries incomplete and requires an affirmative decision for the current head', async () => {
    const files = [{ filename: 'src/large.ts', additions: 8, deletions: 5, content: 'large' }];
    const quote = quoteFor(files, 2);
    expect(quote.output.summary).toContain('explicit trigger is required');

    const noDecision = await executeOfflineLargePrReview(
      { headSha, files },
      review,
      automaticLimit,
    );
    expect(noDecision.mode).toBe('summary-only');
    if (noDecision.mode === 'summary-only') expect(noDecision.requiredReview).toBe('incomplete');

    const negativeDecision = await executeOfflineLargePrReview(
      { headSha, files },
      review,
      automaticLimit,
      {
        headSha,
        approved: false,
      },
    );
    expect(negativeDecision.mode).toBe('summary-only');
    expect(mockRunMockReview).not.toHaveBeenCalled();

    const staleDecision = await executeOfflineLargePrReview(
      { headSha, files },
      review,
      automaticLimit,
      {
        headSha: staleHeadSha,
        approved: true,
      },
    );
    expect(staleDecision.mode).toBe('summary-only');
    expect(mockRunMockReview).not.toHaveBeenCalled();

    const currentDecision = await executeOfflineLargePrReview(
      { headSha, files },
      review,
      automaticLimit,
      {
        headSha,
        approved: true,
      },
    );
    expect(currentDecision.mode).toBe('full');
    expect(mockRunMockReview).toHaveBeenCalledOnce();
    expect(mockRunMockReview).toHaveBeenCalledWith(
      expect.objectContaining({ headSha, files: [{ path: 'src/large.ts', content: 'large' }] }),
    );
  });
});
