import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import {
  executeAdmittedLargePrPreview,
  type AdmittedLargePrFullReviewDecision,
  type AdmittedLargePrPins,
} from '../src/admitted-large-pr-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const repositoryId = '33333333-3333-3333-3333-333333333333';
const installationId = '44444444-4444-4444-4444-444444444444';
const baseSha = 'a'.repeat(40);
const mergeBaseSha = 'c'.repeat(40);
const headSha = 'b'.repeat(40);
const fileSha = 'd'.repeat(40);

const pins: AdmittedLargePrPins = {
  tenantId,
  runId,
  repositoryId,
  pullNumber: 42,
  headSha,
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function makeFile(
  filename: string,
  overrides: {
    status?: string;
    previousFilename?: string;
    additions?: number;
    deletions?: number;
    changes?: number;
    content?: string | null;
  } = {},
) {
  const additions = overrides.additions ?? 1;
  const deletions = overrides.deletions ?? 0;
  const changes = overrides.changes ?? additions + deletions;
  return {
    filename,
    status: overrides.status ?? 'modified',
    sha: fileSha,
    ...(overrides.previousFilename !== undefined
      ? { previousFilename: overrides.previousFilename }
      : {}),
    additions,
    deletions,
    changes,
    content:
      overrides.content === undefined ? `export const value = '${filename}';` : overrides.content,
  };
}

function makeAdmitted(
  options: {
    baseSha?: string;
    mergeBaseSha?: string;
    files?: unknown[];
    contentHash?: string;
    owner?: string;
    repo?: string;
  } = {},
): AdmittedCaptureRead {
  const owner = options.owner ?? 'acme';
  const repo = options.repo ?? 'widget';
  const binding: AdmittedCaptureRead['binding'] = {
    tenantId,
    runId,
    snapshotId: repositoryId,
    repositoryId,
    pullNumber: 42,
    headSha,
    app: 'review',
    installationId,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner,
    repo,
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner,
    repo,
    pullNumber: 42,
    headSha,
    baseSha: options.baseSha ?? baseSha,
    mergeBaseSha: options.mergeBaseSha ?? mergeBaseSha,
    files: options.files ?? [makeFile('src/app.ts', { additions: 6, deletions: 4 })],
    diff: 'captured diff body',
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: repositoryId,
      repositoryId,
      pullNumber: 42,
      headSha,
      app: 'review',
      installationId,
      githubAppId: 2,
      document,
      contentHash: options.contentHash ?? sha256(document),
    },
  };
}

function makeReader(
  factory: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead> = () => makeAdmitted(),
) {
  return {
    read: vi.fn(async () => factory()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

describe('admitted large PR preview', () => {
  it('runs full mock review at the exact threshold using binding identity independently of merge-base divergence', async () => {
    const admitted = makeAdmitted({
      baseSha: 'e'.repeat(40),
      mergeBaseSha: 'f'.repeat(40),
      files: [makeFile('src/app.ts', { additions: 6, deletions: 4 })],
    });
    const preview = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
    );

    expect(preview.binding.repositoryId).toBe(repositoryId);
    expect(preview.contentHash).toBe(admitted.capture.contentHash);
    expect(preview.result.mode).toBe('full');
    if (preview.result.mode === 'full') {
      expect(preview.result.review.tenantId).toBe(tenantId);
      expect(preview.result.review.repository).toBe('acme/widget');
      expect(preview.result.review.pullRequestNumber).toBe(42);
      expect(preview.result.review.headSha).toBe(headSha);
    }
  });

  it('returns an incomplete summary without file bodies one line above the threshold', async () => {
    const secretBody = 'SENSITIVE_FILE_BODY_MARKER_12345';
    const admitted = makeAdmitted({
      files: [makeFile('src/app.ts', { additions: 7, deletions: 4, content: secretBody })],
    });
    const preview = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
    );

    expect(preview.result).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 11,
      filesChanged: 1,
      additions: 7,
      deletions: 4,
      requiredReview: 'incomplete',
    });
    expect(JSON.stringify(preview.result)).not.toContain(secretBody);
    expect(JSON.stringify(preview.result)).not.toContain('content');
  });

  it('counts a renamed file once using its current filename', async () => {
    const admitted = makeAdmitted({
      files: [
        makeFile('src/new-name.ts', {
          status: 'renamed',
          previousFilename: 'src/old-name.ts',
          additions: 5,
          deletions: 3,
          content: 'renamed body',
        }),
      ],
    });
    const preview = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      7,
    );

    expect(preview.result).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 8,
      filesChanged: 1,
      additions: 5,
      deletions: 3,
      requiredReview: 'incomplete',
    });
  });

  it('counts deleted lines including removed files', async () => {
    const admitted = makeAdmitted({
      files: [
        makeFile('src/removed.ts', {
          status: 'removed',
          additions: 0,
          deletions: 12,
          content: 'deleted body',
        }),
      ],
    });
    const preview = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      11,
    );

    expect(preview.result).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 12,
      filesChanged: 1,
      additions: 0,
      deletions: 12,
      requiredReview: 'incomplete',
    });
  });

  it('includes a large generated/excluded file before any file selection', async () => {
    const generatedBody = 'GENERATED_BUNDLE_CONTENT_98765';
    const admitted = makeAdmitted({
      files: [
        makeFile('src/small.ts', { additions: 2, deletions: 1, content: 'small body' }),
        makeFile('dist/bundle.generated.js', {
          additions: 500,
          deletions: 25,
          content: generatedBody,
        }),
      ],
    });
    const preview = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      20,
    );

    expect(preview.result).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 528,
      filesChanged: 2,
      additions: 502,
      deletions: 26,
      requiredReview: 'incomplete',
    });
    expect(JSON.stringify(preview.result)).not.toContain(generatedBody);
    expect(JSON.stringify(preview.result)).not.toContain('small body');
  });

  it('allows absent content in summary mode and rejects it in full mode', async () => {
    const admitted = makeAdmitted({
      files: [makeFile('src/binary-or-missing.ts', { additions: 8, deletions: 4, content: null })],
    });

    const summary = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
    );
    expect(summary.result).toMatchObject({
      mode: 'summary-only',
      changedLines: 12,
      requiredReview: 'incomplete',
    });

    await expect(
      executeAdmittedLargePrPreview(
        makeReader(() => admitted),
        pins,
        12,
      ),
    ).rejects.toThrow('Snapshot content unavailable');

    await expect(
      executeAdmittedLargePrPreview(
        makeReader(() => admitted),
        pins,
        10,
        {
          headSha,
          approved: true,
        },
      ),
    ).rejects.toThrow('Snapshot content unavailable');
  });

  it('keeps stale or malformed decisions in summary mode and honors a matching approved decision', async () => {
    const body = 'OVERSIZED_BODY_MARKER';
    const admitted = makeAdmitted({
      files: [makeFile('src/app.ts', { additions: 15, deletions: 5, content: body })],
    });

    const stale = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
      {
        headSha: 'e'.repeat(40),
        approved: true,
      },
    );
    expect(stale.result).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });
    expect(JSON.stringify(stale.result)).not.toContain(body);

    const malformed = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
      {
        headSha,
        approved: 'true' as unknown as boolean,
      },
    );
    expect(malformed.result).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });

    const approved = await executeAdmittedLargePrPreview(
      makeReader(() => admitted),
      pins,
      10,
      {
        headSha,
        approved: true,
      },
    );
    expect(approved.result.mode).toBe('full');
    if (approved.result.mode === 'full') {
      expect(approved.result.review.headSha).toBe(headSha);
      expect(approved.result.review.repository).toBe('acme/widget');
    }
  });

  it('rejects a revoked read, corrupt capture hash, mismatched changes total, and invalid limit', async () => {
    await expect(
      executeAdmittedLargePrPreview(
        makeReader(() => {
          throw new Error('revoked');
        }),
        pins,
        10,
      ),
    ).rejects.toThrow('revoked');

    const corrupt = makeAdmitted({ contentHash: '0'.repeat(64) });
    await expect(
      executeAdmittedLargePrPreview(
        makeReader(() => corrupt),
        pins,
        10,
      ),
    ).rejects.toThrow('Invalid admitted incremental comparison');

    const badChanges = makeAdmitted({
      files: [makeFile('src/app.ts', { additions: 3, deletions: 2, changes: 99 })],
    });
    await expect(
      executeAdmittedLargePrPreview(
        makeReader(() => badChanges),
        pins,
        10,
      ),
    ).rejects.toThrow('Invalid admitted incremental comparison');

    const reader = makeReader();
    await expect(executeAdmittedLargePrPreview(reader, pins, -1)).rejects.toThrow(
      'Invalid admitted large PR preview',
    );
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('ignores decision mutation while the capture read is pending', async () => {
    const decision: AdmittedLargePrFullReviewDecision = { headSha, approved: false };
    const source = makeReader(() => {
      (decision as { headSha: string; approved: boolean }).approved = true;
      return makeAdmitted({
        files: [makeFile('src/app.ts', { additions: 15, deletions: 0, content: 'secret body' })],
      });
    });

    const preview = await executeAdmittedLargePrPreview(source, pins, 10, decision);
    expect(preview.result).toMatchObject({ mode: 'summary-only', requiredReview: 'incomplete' });
    expect(JSON.stringify(preview.result)).not.toContain('secret body');
  });

  it('honors cancellation before and after the reader returns', async () => {
    const before = new AbortController();
    before.abort();
    await expect(
      executeAdmittedLargePrPreview(makeReader(), pins, 10, undefined, before.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const after = new AbortController();
    const source = makeReader(() => {
      after.abort();
      return makeAdmitted();
    });
    await expect(
      executeAdmittedLargePrPreview(source, pins, 10, undefined, after.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
