import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '@ctr/core';
import { runCli } from '../src/cli.js';
import { runMockReview } from '../src/pipeline.js';
import {
  composeConsolidatedReview as composeWithContext,
  ReviewBodyTooLargeError,
} from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';
const composeConsolidatedReview = (result: Parameters<typeof composeWithContext>[0]) =>
  composeWithContext(result, syntheticDiffContext(result));
import type { MockReviewResult, ReviewInput } from '../src/types.js';
import {
  activeMarkdownNodes,
  activeReferences,
  publicationCases,
  renderedText,
} from './support/publication-fuzz.js';

const fixture: ReviewInput = {
  tenantId: 'tenant-fuzz',
  repository: 'CompleteTech-Review/sandbox',
  pullRequestNumber: 399,
  headSha: 'a'.repeat(40),
  files: [{ path: 'src/eval.ts', content: 'export const run = (input: string) => eval(input);\n' }],
  mandatoryTools: [{ tool: 'tests', status: 'missing' }],
  failureMode: 'fail_open',
};
let baseline: MockReviewResult;
beforeAll(async () => {
  baseline = await runMockReview(fixture);
}, 15_000);

function assertSafe(text: string, id: string, trustedPullRequest?: number): void {
  expect(activeMarkdownNodes(text), id).toEqual([]);
  // The composer deliberately adds its trusted current-PR reference. It is not
  // model-derived input and is the only active reference allowed here.
  const untrusted =
    trustedPullRequest === undefined
      ? text
      : text.replace(`#${trustedPullRequest}.`, 'CURRENT_PR.');
  expect(activeReferences(untrusted), id).toBe(false);
  const rendered = renderedText(text);
  expect(rendered, id).not.toContain('syntheticsecret');
  // This sentinel covers GFM bare autolinks, which CommonMark deliberately lacks.
  expect(rendered, id).not.toMatch(/(?:https?:\/\/|www\.)tracker\.invalid/);
  expect(rendered, id).not.toContain('ghp_' + 'x'.repeat(36));
}

function assertInlineOccurrences(
  result: MockReviewResult,
  payload: ReturnType<typeof composeConsolidatedReview>,
  id: string,
): void {
  expect(payload.review.comments.length, id).toBe(payload.noiseBudget.inlineFindingIds.length);
  payload.review.comments.forEach((comment, position) => {
    const selectedId = payload.noiseBudget.inlineFindingIds[position];
    const matching = result.findings
      .map((finding, index) => ({ finding, index }))
      .filter(({ finding }) => finding.id === selectedId);
    expect(matching, id).toHaveLength(1);
    const selected = matching[0]!;
    const content = renderedText(comment.body);
    for (const [index] of result.findings.entries()) {
      const expected = index === selected.index ? 1 : 0;
      expect(content.split(`EvidenceTitle${index}`).length - 1, id).toBe(expected);
      expect(content.split(`EvidenceBody${index}`).length - 1, id).toBe(expected);
    }
    // A structural API path must address this selected occurrence exactly.
    expect(comment.path, id).toBe(selected.finding.file);
  });
}

function assertFindingRows(result: MockReviewResult, body: string, id: string): void {
  // The composer emits one physical line per row; CommonMark does not parse GFM tables.
  const rows = body
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map(renderedText);
  for (const [index] of result.findings.entries()) {
    const title = `EvidenceTitle${index}`;
    const matching = rows.filter((row) => row.includes(title));
    expect(matching, id).toHaveLength(1);
    for (const [pathIndex] of result.findings.entries()) {
      expect(matching[0]!.split(`EvidencePath${pathIndex}`).length - 1, id).toBe(
        index === pathIndex ? 1 : 0,
      );
    }
  }
}

describe('deterministic publication adversaries', () => {
  it('the independent oracle rejects active markup but accepts escaped literal code', () => {
    expect(activeMarkdownNodes('[link](https://tracker.invalid) ![image](x) <img src=x>')).toEqual([
      'link',
      'image',
      'html_inline',
    ]);
    expect(activeReferences('@octocat #123 GH-456')).toBe(true);
    expect(activeMarkdownNodes('`<img src=x>` \\[literal\\]')).toEqual([]);
  });

  it('the credential oracle rejects escaped tokens that are reconstructed when rendered', () => {
    const token = 'ghp_' + 'x'.repeat(36);
    const escaped = token.replace('_', '\\_');
    expect(renderedText(escaped).trim()).toBe(token);
    expect(() => assertSafe(escaped, 'escaped credential')).toThrow();
  });

  it('rejects the existing secret canary prefix in a focused truncation control', () => {
    const input = 'password=syntheticsecret';
    const assertNoCanaryPrefix = (text: string) => expect(renderedText(text)).not.toContain('synt');
    assertNoCanaryPrefix(sanitizePublishedText(input, { maxLength: 13 }));
    expect(() => assertNoCanaryPrefix(input.slice(0, 13))).toThrow();
  });

  it.each(publicationCases())('sanitizes $id across code-point boundaries', ({ id, input }) => {
    for (const maxLength of [1, 7, 31, 127, 4000]) {
      const text = sanitizePublishedText(input, { maxLength });
      assertSafe(text, `${id}/${maxLength}`);
      expect(Array.from(text).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('keeps deeply nested and maximum-length Unicode adversaries inside the output contract', () => {
    for (const input of [
      '> '.repeat(80) + '[deep](https://tracker.invalid) @octocat',
      '*'.repeat(5000) + '<img src="https://tracker.invalid">',
      '😀'.repeat(65540) + '<img src=x>',
      'safe '.repeat(13000) + 'password=syntheticsecret',
    ]) {
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      assertSafe(output, 'large adversary');
      expect(Array.from(output).length).toBeLessThanOrEqual(65535);
    }
  });

  it.each([0, 1, 2])(
    'keeps composition safe and complete with inline budget %i',
    (maxInlineComments) => {
      for (const { id, input } of publicationCases()) {
        const result: MockReviewResult = {
          ...baseline,
          repository: `EvidenceRepository/${input}`,
          execution: {
            ...baseline.execution,
            agent: { ...baseline.execution.agent, key: `EvidenceAgent ${input}` },
          },
          policy: {
            ...baseline.policy,
            values: { ...baseline.policy.values, maxInlineComments },
            layers: [{ scope: 'request', version: `EvidencePolicy ${input}` }],
          },
          findings: baseline.findings.map((finding, index) => ({
            ...finding,
            severity: 'high',
            evidenceLevel: 'static_tool',
            confidence: 1,
            line: 1,
            title: `EvidenceTitle${index} ${input}`,
            body: `EvidenceBody${index} ${input}`,
            file: `src/EvidencePath${index}/safe.ts`,
          })),
        };
        const before = structuredClone(result);
        const payload = composeConsolidatedReview(result);
        const published = renderedText(payload.review.body);
        expect(published, id).toContain('EvidenceRepository');
        expect(published, id).toContain('EvidenceAgent');
        expect(published, id).toContain('EvidencePolicy');
        result.findings.forEach((_, index) => {
          expect(published.split(`EvidenceTitle${index}`).length - 1, id).toBe(1);
          expect(published.split(`EvidencePath${index}`).length - 1, id).toBe(1);
        });
        assertFindingRows(result, payload.review.body, id);
        assertInlineOccurrences(result, payload, id);
        for (const text of [
          payload.review.body,
          ...payload.review.comments.map((comment) => comment.body),
          payload.check.output.title,
          payload.check.output.summary,
        ]) {
          assertSafe(text, id, fixture.pullRequestNumber);
          expect(Array.from(text).length).toBeLessThanOrEqual(65535);
        }
        expect(payload.summary.findings.total, id).toBe(result.findings.length);
        expect(payload.summary.findings.inline + payload.summary.findings.summaryOnly, id).toBe(
          result.findings.length,
        );
        expect(payload.review.comments.length, id).toBe(maxInlineComments);
        expect(payload.summary.findings.inline, id).toBe(maxInlineComments);
        expect(payload.summary.findings.summaryOnly, id).toBe(
          result.findings.length - maxInlineComments,
        );
        expect(
          [
            ...payload.noiseBudget.inlineFindingIds,
            ...payload.noiseBudget.summaryFindingIds,
          ].sort(),
          id,
        ).toEqual(result.findings.map((finding) => finding.id).sort());
        expect(payload.review.commit_id, id).toBe(fixture.headSha);
        expect(payload.check.head_sha, id).toBe(fixture.headSha);
        expect(payload.summary.workflowState, id).toBe('incomplete');
        expect(payload.summary.completion, id).toBe('incomplete');
        expect(payload.effectiveFailureMode, id).toBe('fail_closed');
        expect(payload.check.conclusion, id).toBe('action_required');
        expect(payload.summary.blocking, id).toBe(true);
        expect(payload.check.output.text, id).toBe(payload.review.body);
        // Hostile paths remain covered as summary text; inline routes use supported paths.
        const hostilePaths = {
          ...result,
          findings: result.findings.map((finding, index) => ({
            ...finding,
            file: `src/EvidencePath${index}/${input}`,
          })),
        };
        const summaryPayload = composeWithContext(hostilePaths);
        expect(summaryPayload.review.comments).toEqual([]);
        assertFindingRows(hostilePaths, summaryPayload.review.body, id);
        assertSafe(summaryPayload.review.body, id, fixture.pullRequestNumber);
        expect(result).toEqual(before);
      }
    },
  );

  it('rejects comments attached to another selected occurrence path', () => {
    const result: MockReviewResult = {
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 2 } },
      findings: baseline.findings.map((finding, index) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        line: 1,
        title: `EvidenceTitle${index}`,
        body: `EvidenceBody${index}`,
        file: `src/EvidencePath${index}.ts`,
      })),
    };
    const payload = composeConsolidatedReview(result);
    expect(payload.review.comments).toHaveLength(2);
    assertInlineOccurrences(result, payload, 'original');
    const [first, second] = payload.review.comments;
    const swapped = {
      ...payload,
      review: {
        ...payload.review,
        comments: [
          { ...first!, path: second!.path },
          { ...second!, path: first!.path },
        ],
      },
    };
    expect(() => assertInlineOccurrences(result, swapped, 'swapped paths')).toThrow();
    const mixed = {
      ...payload,
      review: {
        ...payload.review,
        comments: [{ ...first!, body: `${first!.body}\n\n${second!.body}` }, second!],
      },
    };
    expect(() => assertInlineOccurrences(result, mixed, 'mixed bodies')).toThrow();
    const swappedBodies = {
      ...payload,
      review: {
        ...payload.review,
        comments: [
          { ...first!, body: second!.body },
          { ...second!, body: first!.body },
        ],
      },
    };
    expect(() => assertInlineOccurrences(result, swappedBodies, 'swapped bodies')).toThrow();
    assertFindingRows(result, payload.review.body, 'original rows');
    const swappedRows = payload.review.body
      .replace('EvidencePath0', 'TemporaryPath')
      .replace('EvidencePath1', 'EvidencePath0')
      .replace('TemporaryPath', 'EvidencePath1');
    expect(() => assertFindingRows(result, swappedRows, 'swapped rows')).toThrow();
    const summaryOnly = composeConsolidatedReview({
      ...result,
      policy: { ...result.policy, values: { ...result.policy.values, maxInlineComments: 0 } },
    });
    assertFindingRows(result, summaryOnly.review.body, 'summary-only rows');
    const swappedSummary = summaryOnly.review.body
      .replace('EvidencePath0', 'TemporaryPath')
      .replace('EvidencePath1', 'EvidencePath0')
      .replace('TemporaryPath', 'EvidencePath1');
    expect(() => assertFindingRows(result, swappedSummary, 'swapped summary-only rows')).toThrow();
  });

  it('keeps missing required work non-passing even without a blocking finding', async () => {
    const result = await runMockReview({
      ...fixture,
      files: [{ path: 'src/clean.ts', content: 'export const answer = 42;\n' }],
    });
    expect(result.decision.evaluations.every((finding) => !finding.blocking)).toBe(true);
    const payload = composeConsolidatedReview(result);
    expect(payload.summary.workflowState).toBe('incomplete');
    expect(payload.summary.completion).toBe('incomplete');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.check.conclusion).toBe('action_required');
  });

  it('rejects oversized summary-only composition without dropping evidence or returning a payload', () => {
    const result: MockReviewResult = {
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 0 } },
      findings: Array.from({ length: 400 }, (_, index) => ({
        ...baseline.findings[0]!,
        id: `oversized-${index}`,
        title: 'Evidence'.repeat(70),
      })),
    };
    const before = JSON.stringify(result);
    expect(() => composeConsolidatedReview(result)).toThrow(ReviewBodyTooLargeError);
    expect(JSON.stringify(result)).toBe(before);
    expect(result.decision.blocking).toBe(true);
  });

  it('runs CLI artifacts through the same safe composer and leaves unrelated files untouched', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-publication-fuzz-'));
    try {
      const path = join(directory, 'input.json');
      const artifacts = join(directory, 'artifacts');
      const marker = join(directory, 'unrelated.txt');
      writeFileSync(marker, 'preserve me');
      writeFileSync(
        path,
        JSON.stringify({
          ...fixture,
          policyLayers: [
            { scope: 'request', version: '<img src=x> @octocat', values: { maxInlineComments: 0 } },
          ],
        }),
      );
      const summary = await runCli(path, artifacts);
      const payload = JSON.parse(readFileSync(summary.artifact, 'utf8')) as {
        review: { body: string };
        summary: { workflowState: string; completion: string };
        effectiveFailureMode: string;
        check: { conclusion: string };
      };
      assertSafe(payload.review.body, 'CLI artifact', fixture.pullRequestNumber);
      expect(summary.mergeBlocking).toBe(true);
      expect(summary.completion).toBe('incomplete');
      expect(payload.summary.workflowState).toBe('incomplete');
      expect(payload.summary.completion).toBe('incomplete');
      expect(payload.effectiveFailureMode).toBe('fail_closed');
      expect(payload.check.conclusion).toBe('action_required');
      const existing = readdirSync(artifacts);
      const previousArtifact = readFileSync(summary.artifact, 'utf8');
      writeFileSync(
        path,
        JSON.stringify({
          ...fixture,
          policyLayers: [{ scope: 'request', version: 'fuzz', values: { maxInlineComments: 0 } }],
          files: Array.from({ length: 100 }, (_, index) => ({
            path: `src/fuzz-${index}-${'x'.repeat(800)}.ts`,
            content: `export const run${index} = (input: string) => eval(input);\n`,
          })),
        }),
      );
      await expect(runCli(path, artifacts)).rejects.toBeInstanceOf(ReviewBodyTooLargeError);
      expect(readdirSync(artifacts)).toEqual(existing);
      expect(readFileSync(summary.artifact, 'utf8')).toBe(previousArtifact);
      expect(readFileSync(marker, 'utf8')).toBe('preserve me');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
