import { describe, expect, it } from 'vitest';
import {
  renderVerifiedReceiptComment,
  type CommentInput,
} from '../src/verified-receipt-comment.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const plan: DiffEntry[] = [
  { key: 'issue:a', digest: 'a', action: 'create' },
  { key: 'issue:b', digest: 'b', action: 'no_op', id: 'id-b' },
  { key: 'issue:c', digest: 'c', action: 'update', id: 'id-c' },
  { key: 'sub_issue:a-b', digest: 'd', action: 'create' },
  { key: 'blocked_by:b-c', digest: 'e', action: 'no_op', id: 'id-e' },
];
const evidence: ReceiptEvidence[] = plan.flatMap((entry, index) => [
  ...(entry.action === 'no_op'
    ? []
    : [{ binding, key: entry.key, type: 'begin_write' as const, atMs: index }]),
  {
    binding,
    key: entry.key,
    type: 'read_back' as const,
    observation: {
      key: entry.key,
      digest: entry.digest,
      id: entry.action === 'create' ? `id-${index}` : entry.id,
    },
  },
]);
const input: CommentInput = {
  binding,
  approvedBinding: binding,
  plan,
  evidence,
  approvedCounts: { issue: 3, label: 0, milestone: 0, sub_issue: 1, blocked_by: 1 },
  issueNumbers: [
    { key: 'issue:a', number: 10 },
    { key: 'issue:b', number: 11 },
    { key: 'issue:c', number: 13 },
  ],
  ready: 2,
  projectUrl: 'https://github.com/orgs/example/projects/1',
  firstViewUrl: 'https://github.com/orgs/example/projects/1/views/1',
};

describe('verified receipt comment', () => {
  it('renders absolute validated destinations for single-slash HTTPS links', () => {
    const projectUrl = 'https:/example.com/projects/1?x=1&y=2';
    const firstViewUrl = 'https:/example.com/projects/1/views/1';
    const text = renderVerifiedReceiptComment({ ...input, projectUrl, firstViewUrl });
    const links = [...text.matchAll(/\]\(([^)]+)\)/gu)].map((match) =>
      match[1]!.replaceAll('&amp;', '&'),
    );
    expect(links).toEqual([new URL(projectUrl).href, new URL(firstViewUrl).href]);
    for (const link of links) {
      expect(new URL(link, 'https://github.com/org/repo/issues/1').href).toBe(link);
    }
  });
  it('escapes ampersands in both Markdown destinations without changing their URLs', () => {
    const projectUrl = 'https://example.com/project?a=1&copy;&b=2';
    const firstViewUrl = 'https://example.com/views/1?q=roadmap&#169;&amp;';
    const text = renderVerifiedReceiptComment({ ...input, projectUrl, firstViewUrl });
    expect(text).toContain(
      '[Project](https://example.com/project?a=1&amp;copy;&amp;b=2) · ' +
        '[First view](https://example.com/views/1?q=roadmap&amp;#169;&amp;amp;)',
    );
  });
  it('renders truthful counts, links, readiness, and noncontiguous issue ranges', () => {
    const snapshot = structuredClone(input);
    const text = renderVerifiedReceiptComment(input);
    expect(text).toContain('#10–#11, #13');
    expect(text).toContain('Created: 2');
    expect(text).toContain('Updated: 1');
    expect(text).toContain('Reused unchanged: 2');
    expect(text).toContain('Sub-issue links: 1');
    expect(text).toContain('Blocked-by links: 1');
    expect(text).toContain('Ready issues: 2 of 3');
    expect(text).toContain(input.firstViewUrl);
    expect(input).toEqual(snapshot);
  });
  it('supports no creates', () => {
    const existing = [{ key: 'issue:a', digest: 'a', action: 'no_op', id: 'a' }] as const;
    expect(
      renderVerifiedReceiptComment({
        ...input,
        plan: existing,
        evidence: [
          {
            binding,
            key: 'issue:a',
            type: 'read_back',
            observation: { key: 'issue:a', digest: 'a', id: 'a' },
          },
        ],
        approvedCounts: { issue: 1, label: 0, milestone: 0, sub_issue: 0, blocked_by: 0 },
        issueNumbers: [{ key: 'issue:a', number: 8 }],
        ready: 0,
      }),
    ).toContain('Created: 0');
  });
  it('rejects incomplete or mismatched verification', () => {
    expect(() =>
      renderVerifiedReceiptComment({ ...input, evidence: evidence.slice(0, 1) }),
    ).toThrow();
    expect(() =>
      renderVerifiedReceiptComment({ ...input, binding: { ...binding, digest: 'different' } }),
    ).toThrow();
    expect(() =>
      renderVerifiedReceiptComment({ ...input, approvedBinding: { ...binding, session: 'other' } }),
    ).toThrow();
    expect(() =>
      renderVerifiedReceiptComment({
        ...input,
        approvedCounts: { ...input.approvedCounts, issue: 4 },
      }),
    ).toThrow();
    expect(() =>
      renderVerifiedReceiptComment({ ...input, issueNumbers: input.issueNumbers.slice(1) }),
    ).toThrow();
    expect(() => renderVerifiedReceiptComment({ ...input, ready: 4 })).toThrow();
  });
  it('rejects duplicate issue numbers and keys', () => {
    expect(() =>
      renderVerifiedReceiptComment({
        ...input,
        issueNumbers: [
          input.issueNumbers[0]!,
          { key: 'issue:b', number: 10 },
          input.issueNumbers[2]!,
        ],
      }),
    ).toThrow();
    expect(() =>
      renderVerifiedReceiptComment({
        ...input,
        issueNumbers: [input.issueNumbers[0]!, input.issueNumbers[0]!, input.issueNumbers[2]!],
      }),
    ).toThrow();
  });
  it.each([
    'https://example.com%29.test/p',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
    'https://example.com/)\nunsafe',
    'http://example.com/',
  ])('rejects unsafe links %s', (url) => {
    expect(() => renderVerifiedReceiptComment({ ...input, projectUrl: url })).toThrow();
    expect(() => renderVerifiedReceiptComment({ ...input, firstViewUrl: url })).toThrow();
  });
});
