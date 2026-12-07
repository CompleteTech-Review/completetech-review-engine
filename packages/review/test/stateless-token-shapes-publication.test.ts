import { beforeAll, describe, expect, it } from 'vitest';
import {
  composeConsolidatedReview,
  runMockReview,
  type DryRunPayload,
  type MockReviewResult,
} from '../src/index.js';
import { renderedText } from './support/publication-fuzz.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

// Independent synthetic fixture for the public publication API.
const installation =
  'ghs_7654321_eyJhbGciOiJFUzI1NiJ9.' +
  'PublicationPayload_A-z09'.repeat(14).slice(0, 320) +
  '.' +
  'PublicationSignature_A-z09'.repeat(7).slice(0, 166) +
  '_TrailingCanary-Az09._-';
let baseline: MockReviewResult;

beforeAll(async () => {
  baseline = await runMockReview({
    tenantId: 'tenant-stateless-shapes',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 1088,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/eval.ts', content: 'export const run = (x: string) => eval(x);\n' }],
  });
}, 15_000);

function publicationInput(value: string, slashedRepository = true): MockReviewResult {
  return {
    ...baseline,
    repository: `${slashedRepository ? 'EvidenceRepository/' : 'EvidenceRepository'} ${value} AfterRepository`,
    execution: {
      ...baseline.execution,
      agent: { ...baseline.execution.agent, key: `EvidenceAgent ${value} AfterAgent` },
    },
    policy: {
      ...baseline.policy,
      values: { ...baseline.policy.values, maxInlineComments: 1 },
      layers: [{ scope: 'request', version: `EvidencePolicy ${value} AfterPolicy` }],
    },
    findings: baseline.findings.map((finding) => ({
      ...finding,
      severity: 'high',
      evidenceLevel: 'static_tool',
      confidence: 1,
      title: `EvidenceTitle ${value} AfterTitle`,
      body: `EvidenceBody ${value} AfterBody`,
    })),
  };
}

function publishedText(payload: DryRunPayload): string[] {
  return [
    payload.review.body,
    ...payload.review.comments.map((comment) => comment.body),
    payload.check.output.title,
    payload.check.output.summary,
    payload.check.output.text ?? '',
  ];
}

describe('stateless token publication through public exports', () => {
  it.each([
    ['plain', (value: string) => value],
    ['entity encoded', (value: string) => value.replaceAll('_', '&#95;').replaceAll('.', '&#46;')],
    ['inline code', (value: string) => `\`${value}\``],
    ['fenced code', (value: string) => `\n\n\`\`\`text\n${value}\n\`\`\`\n\n`],
  ])('removes complete %s tokens from review, inline and check output', (_, wrap) => {
    const result = publicationInput(wrap(installation));
    const before = structuredClone(result);
    const payload = composeConsolidatedReview(result, syntheticDiffContext(result));
    const expectedInput = publicationInput(wrap('[REDACTED]'));
    const expected = composeConsolidatedReview(expectedInput, syntheticDiffContext(expectedInput));
    expect(payload.review.comments).toHaveLength(1);
    expect(publishedText(payload)).toEqual(publishedText(expected));
    // Also cover unslashed repository strings via summary/check off-diff fallback.
    const unslashedPayload = composeConsolidatedReview(publicationInput(wrap(installation), false));
    const unslashedExpected = composeConsolidatedReview(
      publicationInput(wrap('[REDACTED]'), false),
    );
    expect(unslashedPayload.review.comments).toEqual([]);
    expect(publishedText(unslashedPayload)).toEqual(publishedText(unslashedExpected));
    for (const text of [...publishedText(payload), ...publishedText(unslashedPayload)]) {
      const rendered = renderedText(text);
      for (const fragment of [
        'ghs_7654321',
        'PublicationPayload',
        'PublicationSignature',
        'TrailingCanary',
      ]) {
        expect(rendered).not.toContain(fragment);
      }
    }
    expect(renderedText(payload.review.body)).toContain('AfterRepository');
    expect(renderedText(payload.review.body)).toContain('AfterPolicy');
    expect(renderedText(payload.review.comments[0]!.body)).toContain('AfterBody');
    expect(renderedText(unslashedPayload.review.body)).toContain('AfterRepository');
    expect(result).toEqual(before);
  });

  it('preserves unrelated JWT and explanatory prose in published evidence', () => {
    const ordinary = 'eyJhbGciOiJFUzI1NiJ9.PublicPayload.PublicSignature';
    const input = publicationInput(ordinary);
    const payload = composeConsolidatedReview(input, syntheticDiffContext(input));
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [payload.review.body, payload.review.comments[0]!.body]) {
      expect(renderedText(text)).toContain(ordinary);
      expect(renderedText(text)).toContain('EvidenceTitle');
      expect(renderedText(text)).toContain('AfterTitle');
    }
    expect(renderedText(payload.review.comments[0]!.body)).toContain('EvidenceBody');
    expect(renderedText(payload.review.comments[0]!.body)).toContain('AfterBody');
  });
});
