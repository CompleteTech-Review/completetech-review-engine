import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkflowStateSchema } from '@ctr/core';
import { expect, it } from 'vitest';
import {
  composeConsolidatedReview,
  MockReviewPublisher,
  runMockReview,
  renderDryRunPayload,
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
    { ...payload, reviewEventPolicy: 'state_driven' },
    { ...payload, summary: { ...payload.summary, reviewEventPolicy: 'state_driven' } },
    {
      ...payload,
      reviewEventPolicy: 'state_driven',
      summary: { ...payload.summary, reviewEventPolicy: 'state_driven' },
    },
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

it('keeps state-driven previews in memory while v1 artifacts use COMMENT', async () => {
  const result = await runMockReview({
    tenantId: 'fixture',
    repository: 'example/project',
    pullRequestNumber: 7,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }],
    reviewEventPolicy: 'state_driven',
  });
  expect(renderDryRunPayload(result).review.event).toBe('APPROVE');
  for (const state of WorkflowStateSchema.options) {
    const scenario = { ...result, workflowState: { ...result.workflowState, state } };
    const artifact = composeConsolidatedReview(scenario);
    expect(artifact.review.event).toBe('COMMENT');
    expect(artifact.summary.reviewEvent).toBe('COMMENT');
    expect(artifact.reviewEventPolicy).toBe('comment_only');
    expect(artifact.summary.reviewEventPolicy).toBe('comment_only');
    expect(artifact.check).toEqual(renderDryRunPayload(scenario).check);
  }
  const payload = composeConsolidatedReview(result);
  const directory = mkdtempSync(join(tmpdir(), 'publication-event-'));
  try {
    for (const event of ['APPROVE', 'REQUEST_CHANGES'] as const) {
      const bad = {
        ...payload,
        review: { ...payload.review, event },
        summary: { ...payload.summary, reviewEvent: event },
      };
      for (const value of [bad, { ...payload, toJSON: () => bad }]) {
        expect(() => storeDryRunPayload(value, directory)).toThrow();
        expect(() => new MockReviewPublisher(directory).publish(value)).toThrow();
        expect(readdirSync(directory)).toEqual([]);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('allows only comment-only COMMENT artifacts at both writer boundaries', async () => {
  const result = await runMockReview({
    tenantId: 'fixture',
    repository: 'example/project',
    pullRequestNumber: 7,
    headSha: 'a'.repeat(40),
    files: [],
  });
  const payload = composeConsolidatedReview(result);
  const directory = mkdtempSync(join(tmpdir(), 'publication-policy-'));
  const sentinel = join(directory, 'existing.txt');
  try {
    writeFileSync(sentinel, 'unchanged');
    for (const policy of ['comment_only', 'state_driven'] as const) {
      for (const event of ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const) {
        const candidate = {
          ...payload,
          reviewEventPolicy: policy,
          review: { ...payload.review, event },
          summary: { ...payload.summary, reviewEventPolicy: policy, reviewEvent: event },
        };
        if (policy === 'comment_only' && event === 'COMMENT') continue;
        expect(() => storeDryRunPayload(candidate, directory)).toThrow();
        expect(() => new MockReviewPublisher(directory).publish(candidate)).toThrow();
        expect(readdirSync(directory)).toEqual(['existing.txt']);
        expect(readFileSync(sentinel, 'utf8')).toBe('unchanged');
      }
    }
    expect(() => storeDryRunPayload(payload, directory)).not.toThrow();
    expect(() => new MockReviewPublisher(directory).publish(payload)).not.toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
