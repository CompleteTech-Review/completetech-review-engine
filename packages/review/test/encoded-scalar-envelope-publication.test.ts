import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '../src/index.js';
import { activeMarkdownNodes, renderedText } from './support/publication-fuzz.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

let baseline: MockReviewResult;
beforeAll(async () => {
  baseline = await runMockReview({
    tenantId: 'tenant-encoded-envelopes',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 1203,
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

describe('exact encoded scalar envelopes on public publication surfaces (#1203)', () => {
  it.each([
    'secret=&quot;HeadCanary " keep=TailCanary words&quot; public &quot; evidence &quot; END',
    'secret=&#x27;HeadCanary \\&#x27; keep=TailCanary&#x27; public &#x27; evidence &#x27; END',
    '{"api_key": &#34;HeadCanary, "user": "TailCanary"&#34;, "note": "public evidence END"}',
  ])('withholds the complete envelope and keeps later prose: %s', (input) => {
    for (const text of publishedSurfaces(input)) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('HeadCanary');
      expect(rendered).not.toContain('TailCanary');
      expect(rendered).toContain('public');
      expect(rendered).toContain('evidence');
      expect(rendered).toContain('END');
    }
  });

  it.each([
    '"a": "b", api_key = "S3"HiddenTail", user=x &',
    '"a": "b", api_key = &#x22;S3\\"HiddenTail&#x22;, user=bob &amp;',
    'secret=&quot;HeadCanary " HiddenTail public " evidence " END',
    'a ⸮ b ⸰ c secret=&quot;HeadCanary HiddenTail&quot; public',
    'secret=&quot;HeadCanary &#xE003; HiddenTail&quot; public',
    '"unclosed secret=&quot;HeadCanary HiddenTail&quot; public',
  ])('never publishes text the existing passes withhold: %s', (input) => {
    for (const text of publishedSurfaces(input)) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('HeadCanary');
      expect(rendered).not.toContain('HiddenTail');
      expect(rendered).not.toMatch(/[\uE002\uE003\uE004]/);
      expect(activeMarkdownNodes(text)).toEqual([]);
    }
  });

  it.each([
    'postgres://secret=\n&quot;HeadCanary TailCanary&quot;- item',
    'token=secret=\n&quot;HeadCanary TailCanary&quot;+ item',
    'Bearer secret=\n&quot;HeadCanary TailCanary&quot;1. item',
    'postgres://secret=\n&quot;HeadCanary TailCanary&quot;---',
  ])('keeps line-start Markdown block markers escaped on publication surfaces: %s', (input) => {
    for (const text of publishedSurfaces(input)) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('HeadCanary');
      expect(rendered).not.toContain('TailCanary');
      expect(text).not.toMatch(/^(?:[-+] |1\. |---$)/m);
      expect(activeMarkdownNodes(text)).toEqual([]);
    }
  });
});
