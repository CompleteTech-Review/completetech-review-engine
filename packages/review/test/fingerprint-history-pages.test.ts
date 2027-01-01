import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import {
  assemblePostedFingerprintHistoryFromPages,
  type PostedFingerprintHistoryPageSet,
  type PostedFingerprintReceiptPage,
} from '../src/fingerprint-history-pages.js';
import { runMockReview } from '../src/pipeline.js';
import type { PostedFingerprintReceiptObservation } from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const scope = {
  snapshotId: 'snap-1',
  tenantId: 'tenant',
  repository: 'sample/repo',
  pullRequestNumber: 7,
  ...identity,
};

const fixture = new URL('../../../fixtures/evaluation/behavioral-v1/', import.meta.url);
const fixtureDiff = readFileSync(new URL('change.diff', fixture), 'utf8');
const diff = `diff --git a/src/start.ts b/src/start.ts\n${fixtureDiff}`;
const headContent = readFileSync(new URL('head.ts', fixture), 'utf8');

function observation(
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'receipt-1',
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    algorithm: scope.algorithm,
    anchorCodec: scope.anchorCodec,
    fingerprint: 'repeated-fingerprint',
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function page(
  pageNumber: number,
  nextPageNumber: number | null,
  observations: readonly PostedFingerprintReceiptObservation[],
  overrides: Partial<PostedFingerprintReceiptPage> = {},
): PostedFingerprintReceiptPage {
  return {
    ...scope,
    pageNumber,
    nextPageNumber,
    truncated: false,
    observations,
    ...overrides,
  };
}

function pageSet(
  pages: readonly PostedFingerprintReceiptPage[],
  overrides: Partial<PostedFingerprintHistoryPageSet> = {},
): PostedFingerprintHistoryPageSet {
  return {
    ...scope,
    pages,
    ...overrides,
  };
}

it('replays a confirmed inline receipt on the last page through planReviewWithPostedFingerprints', async () => {
  const assembled = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [
        observation({
          receiptId: 'summary-1',
          fingerprint: 'summary-only-fingerprint',
          placement: 'summary',
        }),
        observation({
          receiptId: 'planned-1',
          fingerprint: 'planned-fingerprint',
          outcome: 'planned',
        }),
      ]),
      page(2, 3, [
        observation({
          receiptId: 'failed-1',
          fingerprint: 'failed-fingerprint',
          outcome: 'failed',
        }),
      ]),
      page(3, null, [
        observation({
          receiptId: 'inline-last-page',
          fingerprint: 'repeated-fingerprint',
          placement: 'inline',
          outcome: 'confirmed',
        }),
        observation({
          receiptId: 'inline-last-page',
          fingerprint: 'repeated-fingerprint',
          placement: 'inline',
          outcome: 'confirmed',
        }),
      ]),
    ]),
  );

  expect(assembled).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['repeated-fingerprint'],
    },
  });
  if (assembled.status !== 'projected') throw new Error('expected projected history');

  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: 'b'.repeat(40),
    files: [{ path: 'src/start.ts', content: headContent }],
  });
  const makeFinding = (id: string, fingerprint: string): Finding => ({
    id,
    fingerprint,
    agentId: base.execution.agent.key,
    title: id,
    body: 'fixture anchored finding',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/start.ts',
    line: 2,
    status: 'open',
    headSha: base.headSha,
  });
  const nextPush = {
    ...base,
    fingerprintIdentity: identity,
    findings: [
      makeFinding('repeated', 'repeated-fingerprint'),
      makeFinding('fresh', 'fresh-fingerprint'),
      makeFinding('summary-prev', 'summary-only-fingerprint'),
    ],
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 3 } },
  };
  const context = {
    snapshot: {
      owner: 'sample',
      repo: 'repo',
      pullNumber: scope.pullRequestNumber,
      headSha: nextPush.headSha,
      diff,
      files: [
        {
          filename: 'src/start.ts',
          status: 'modified',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(headContent)}\0`)
            .update(headContent)
            .digest('hex'),
          additions: 1,
          deletions: 0,
          changes: 1,
          content: headContent,
        },
      ],
    },
  };

  const plan = planReviewWithPostedFingerprints(nextPush, context, assembled.history);
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['repeated']);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['fresh', 'summary-prev']);
  expect(plan.postedOnSuccess).toEqual(['fresh-fingerprint', 'summary-only-fingerprint']);
});

it('projects empty history for summary-only posts without suppressing findings', () => {
  const result = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [observation({ receiptId: 'sum-1', fingerprint: 'fp-1', placement: 'summary' })]),
      page(2, null, [
        observation({ receiptId: 'sum-2', fingerprint: 'fp-2', placement: 'summary' }),
      ]),
    ]),
  );

  expect(result).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: [],
    },
  });
});

it('blocks conflicting duplicates and ambiguous observations across page boundaries', () => {
  const conflicting = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [observation({ receiptId: 'dup-id', fingerprint: 'fp-a' })]),
      page(2, null, [observation({ receiptId: 'dup-id', fingerprint: 'fp-b' })]),
    ]),
  );
  expect(conflicting).toEqual({ status: 'blocked', reason: 'conflict' });

  const ambiguous = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [observation({ receiptId: 'ok-1', fingerprint: 'fp-a' })]),
      page(2, null, [observation({ receiptId: 'uncertain-2', outcome: 'ambiguous' })]),
    ]),
  );
  expect(ambiguous).toEqual({ status: 'blocked', reason: 'ambiguous' });
});

it('blocks when the snapshot identity changes across pages', () => {
  const changed = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [observation({ receiptId: 'r-1' })]),
      page(2, null, [observation({ receiptId: 'r-2' })], { snapshotId: 'snap-2' }),
    ]),
  );
  expect(changed).toEqual({ status: 'blocked', reason: 'snapshot_mismatch' });
});

it('blocks when tenant, repository, PR number, or fingerprint versions drift across pages', () => {
  const mismatches: Partial<PostedFingerprintReceiptPage>[] = [
    { tenantId: 'other-tenant' },
    { repository: 'other/repo' },
    { pullRequestNumber: 8 },
    { algorithm: 'ctr-finding/v1' },
    { anchorCodec: 'other-codec' },
  ];

  for (const override of mismatches) {
    const result = assemblePostedFingerprintHistoryFromPages(
      pageSet([
        page(1, 2, [observation({ receiptId: 'r-1' })]),
        page(2, null, [observation({ receiptId: 'r-2' })], override),
      ]),
    );
    expect(result).toEqual({ status: 'blocked', reason: 'scope_mismatch' });
  }
});

it('matches repository case-insensitively across pages and observations', () => {
  const result = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, null, [observation({ receiptId: 'r-1', repository: 'Sample/Repo' })], {
        repository: 'SAMPLE/REPO',
      }),
    ]),
  );
  expect(result).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['repeated-fingerprint'],
    },
  });
});

it('blocks missing, gapped, out-of-order, or unclosed pages without returning partial history', () => {
  const cases: Array<[readonly PostedFingerprintReceiptPage[], 'incomplete' | 'non_contiguous']> = [
    [[], 'incomplete'],
    [[page(1, 2, [observation()])], 'incomplete'],
    [[page(2, null, [observation()])], 'non_contiguous'],
    [
      [
        page(1, 2, [observation({ receiptId: 'r-1' })]),
        page(3, null, [observation({ receiptId: 'r-3' })]),
      ],
      'non_contiguous',
    ],
    [
      [
        page(1, 3, [observation({ receiptId: 'r-1' })]),
        page(2, null, [observation({ receiptId: 'r-2' })]),
      ],
      'non_contiguous',
    ],
    [
      [
        page(2, null, [observation({ receiptId: 'r-2' })]),
        page(1, 2, [observation({ receiptId: 'r-1' })]),
      ],
      'non_contiguous',
    ],
    [
      [
        page(1, null, [observation({ receiptId: 'r-1' })]),
        page(2, null, [observation({ receiptId: 'r-2' })]),
      ],
      'non_contiguous',
    ],
  ];

  for (const [pages, expectedReason] of cases) {
    const result = assemblePostedFingerprintHistoryFromPages(pageSet(pages));
    expect(result).toEqual({ status: 'blocked', reason: expectedReason });
    expect('history' in result).toBe(false);
  }
});

it('blocks truncated pages and inputs exceeding page or observation bounds', () => {
  const truncatedFlag = assemblePostedFingerprintHistoryFromPages(
    pageSet([
      page(1, 2, [observation({ receiptId: 'r-1' })]),
      page(2, null, [observation({ receiptId: 'r-2' })], { truncated: true }),
    ]),
  );
  expect(truncatedFlag).toEqual({ status: 'blocked', reason: 'truncated' });

  const overMaxPages = assemblePostedFingerprintHistoryFromPages(
    pageSet(
      [
        page(1, 2, [observation({ receiptId: 'r-1' })]),
        page(2, null, [observation({ receiptId: 'r-2' })]),
      ],
      { maxPages: 1 },
    ),
  );
  expect(overMaxPages).toEqual({ status: 'blocked', reason: 'truncated' });

  const overMaxObservations = assemblePostedFingerprintHistoryFromPages(
    pageSet(
      [
        page(1, 2, [
          observation({ receiptId: 'r-1', fingerprint: 'fp-1' }),
          observation({ receiptId: 'r-2', fingerprint: 'fp-2' }),
        ]),
        page(2, null, [observation({ receiptId: 'r-3', fingerprint: 'fp-3' })]),
      ],
      { maxObservations: 2 },
    ),
  );
  expect(overMaxObservations).toEqual({ status: 'blocked', reason: 'truncated' });
});

it('snapshots changing page fields once and rejects invalid or sparse inputs', () => {
  let snapshotReads = 0;
  const unstablePage = {
    ...page(1, null, [observation({ receiptId: 'r-1' })]),
    get snapshotId() {
      snapshotReads += 1;
      return snapshotReads === 1 ? scope.snapshotId : 'mutated-snapshot';
    },
  } as PostedFingerprintReceiptPage;

  expect(assemblePostedFingerprintHistoryFromPages(pageSet([unstablePage]))).toMatchObject({
    status: 'projected',
    history: { fingerprints: ['repeated-fingerprint'] },
  });
  expect(snapshotReads).toBe(1);

  const sparsePages = [page(1, null, [observation()])];
  sparsePages.length = 2;
  expect(assemblePostedFingerprintHistoryFromPages(pageSet(sparsePages))).toEqual({
    status: 'blocked',
    reason: 'invalid',
  });

  expect(
    assemblePostedFingerprintHistoryFromPages(
      pageSet([page(1, null, [observation()])], { snapshotId: '   ' }),
    ),
  ).toEqual({ status: 'blocked', reason: 'invalid' });

  expect(
    assemblePostedFingerprintHistoryFromPages(
      pageSet([page(1, null, [observation()])], { maxPages: 0 }),
    ),
  ).toEqual({ status: 'blocked', reason: 'invalid' });
});
