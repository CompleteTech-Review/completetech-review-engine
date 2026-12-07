import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '../src/index.js';
import { activeMarkdownNodes, renderedText } from './support/publication-fuzz.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

let baseline: MockReviewResult;
beforeAll(async () => {
  baseline = await runMockReview({
    tenantId: 'tenant-sanitizer-bundle',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 1088,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/eval.ts', content: 'export const run = (x: string) => eval(x);\n' }],
  });
}, 15_000);

function publishedSurfaces(input: string): string[] {
  const inlineInput: MockReviewResult = {
    ...baseline,
    policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
    findings: baseline.findings.map((finding) => ({
      ...finding,
      severity: 'high',
      evidenceLevel: 'static_tool',
      confidence: 1,
      title: input,
      body: input,
    })),
  };
  const inlinePayload = composeConsolidatedReview(inlineInput, syntheticDiffContext(inlineInput));
  expect(inlinePayload.review.comments).toHaveLength(1);
  // Also cover hostile unslashed repository strings via summary/check off-diff fallback.
  const hostileRepoPayload = composeConsolidatedReview({ ...inlineInput, repository: input });
  expect(hostileRepoPayload.review.comments).toEqual([]);
  return [
    inlinePayload.review.body,
    inlinePayload.review.comments[0]!.body,
    inlinePayload.check.output.text ?? '',
    hostileRepoPayload.review.body,
    hostileRepoPayload.check.output.text ?? '',
  ];
}

describe('sanitizer security bundle on composed publication surfaces', () => {
  it.each([
    // #1241: nested quotes never leak internal CTRQK/CTRNAME markers or values
    [
      '\'password="secret":BUNDLE_SECRET\' SENTINEL',
      ['BUNDLE_SECRET', 'CTRQK', 'CTRNAME'],
      'SENTINEL',
    ],
    // #1224: Default_Ignorable_Code_Point (Hangul filler + Tag char) inside tokens/keys
    ['gh\u115Fs_BUNDLE_SECRET_9876543210 SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    ['sec&#xE0061;ret=BUNDLE_SECRET SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    // #1218: split ghs_ prefix and legacy token shapes
    ['**ghs**_BUNDLE_SECRET_9876543210 SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    ['**AKIA**IOSFODNN7EXAMPLE SENTINEL', ['IOSFODNN7EXAMPLE'], 'SENTINEL'],
    ['gh*p*_BUNDLESECRET9876543210 SENTINEL', ['BUNDLESECRET'], 'SENTINEL'],
    // #1117 & #1186: encoded/formatted keys + encoded delimiters + stray quote monotonicity
    ['password=one,se&#99;ret="BUNDLE_SECRET" SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    ['secret &#61; &quot;BUNDLE_SECRET&quot; SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    ['"unclosed prefix password="BUNDLE_SECRET" SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    // #1088 + ADR 0011: pending removed-owner continuations & hidden ghs_ bodies
    [
      '<!--password=--><span title="private"> "BUNDLE_SECRET" SENTINEL',
      ['BUNDLE_SECRET', 'private'],
      'SENTINEL',
    ],
    ['<!--Bearer -->BUNDLE_SECRET SENTINEL', ['BUNDLE_SECRET'], 'SENTINEL'],
    ['ghs_12345<!--6789012345-->67890 SENTINEL', ['ghs_12345', '67890'], 'SENTINEL'],
  ])(
    'withholds secrets, keeps sentinel evidence, and introduces no active Markdown: %s',
    (input, forbidden, expected) => {
      for (const surface of publishedSurfaces(input)) {
        const rendered = renderedText(surface);
        for (const secret of forbidden) {
          expect(rendered).not.toContain(secret);
        }
        expect(rendered).toContain(expected);
        expect(rendered).not.toMatch(/[\uE000-\uE004]/);
        expect(activeMarkdownNodes(surface)).toEqual([]);
      }
    },
  );

  it('withholds values behind >500-char credential keys across all composed publication surfaces (#1117)', () => {
    const input = `password=one,${'A'.repeat(501)}secret = "BUNDLE_SECRET" SENTINEL`;
    const surfaces = publishedSurfaces(input);
    const [reviewBody, inlineCommentBody, checkText, hostileReviewBody, hostileCheckText] =
      surfaces;
    for (const surface of surfaces) {
      const rendered = renderedText(surface);
      expect(rendered).not.toContain('BUNDLE_SECRET');
      expect(rendered).not.toMatch(/[\uE000-\uE004]/);
      expect(activeMarkdownNodes(surface)).toEqual([]);
    }
    // Finding bodies have a 4,000-unit budget (summary/check titles are bounded at 500
    // units), so the inline comment retains the trailing sentinel after the 501-char key.
    expect(renderedText(inlineCommentBody!)).toContain('SENTINEL');
    expect(renderedText(reviewBody!)).toContain('[REDACTED]');
    expect(renderedText(checkText!)).toContain('[REDACTED]');
    expect(renderedText(hostileReviewBody!)).toContain('[REDACTED]');
    expect(renderedText(hostileCheckText!)).toContain('[REDACTED]');
  });
});
