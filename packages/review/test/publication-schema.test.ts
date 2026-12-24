import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  composeConsolidatedReview,
  MockReviewPublisher,
  runMockReview,
  storeDryRunPayload,
  type DryRunPayload,
} from '../src/index.js';

it('validates rendered review and check output before either local writer creates a file', async () => {
  const result = await runMockReview({
    tenantId: 'fixture',
    repository: 'example/project',
    pullRequestNumber: 7,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const payload = composeConsolidatedReview(result);
  const invalid: unknown[] = [
    { ...payload, dryRun: false },
    { ...payload, writes: ['sent'] },
    { ...payload, repository: '' },
    { ...payload, pullRequestNumber: 0 },
    { ...payload, summary: { ...payload.summary, headSha: 'b'.repeat(40) } },
    { ...payload, summary: { ...payload.summary, runId: 'other' } },
    { ...payload, summary: { ...payload.summary, reviewEvent: 'APPROVE' } },
    { ...payload, summary: { ...payload.summary, checkConclusion: 'failure' } },
    { ...payload, toJSON: () => ({ ...payload, review: { ...payload.review, event: 'INVALID' } }) },
    { ...payload, review: { ...payload.review, event: 'APPROVED' } },
    { ...payload, review: { ...payload.review, commit_id: 'b'.repeat(40) } },
    {
      ...payload,
      review: { ...payload.review, comments: [{ path: 'a', line: 0, side: 'RIGHT', body: 'x' }] },
    },
    { ...payload, review: { ...payload.review, body: 'x'.repeat(65_536) } },
    { ...payload, check: { ...payload.check, output: { ...payload.check.output, text: null } } },
    { ...payload, summary: { ...payload.summary, reviewKey: '../invalid' } },
  ];
  const directory = mkdtempSync(join(tmpdir(), 'publication-schema-'));
  try {
    for (const value of invalid) {
      expect(() => storeDryRunPayload(value as DryRunPayload, directory)).toThrow();
      expect(() => new MockReviewPublisher(directory).publish(value as DryRunPayload)).toThrow();
      expect(readdirSync(directory)).toEqual([]);
    }
    expect(() => storeDryRunPayload(payload, directory)).not.toThrow();
    expect(() => new MockReviewPublisher(directory).publish(payload)).not.toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  for (const identity of [
    { runId: 'run` @someone', headSha: result.headSha },
    { runId: result.runId, headSha: 'bad-sha' },
    { runId: result.runId, headSha: result.headSha, pullRequestNumber: '@someone' },
  ]) {
    expect(() =>
      composeConsolidatedReview({ ...result, ...identity } as unknown as typeof result),
    ).toThrow();
  }
});
