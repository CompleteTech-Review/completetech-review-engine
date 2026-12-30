import { describe, expect, it } from 'vitest';
import type { Assessment } from '../app/dashboard-preview/comparison/comparison';
import { renderComparisonMarkdown } from '../app/dashboard-preview/comparison/markdown';

const baseAssessments: [Assessment, Assessment] = [
  {
    name: 'Assessment A',
    status: 'Completed',
    policyDecision: 'Human review requested',
    findings: [
      {
        id: 'example-boundary',
        title: 'Check an access boundary',
        vote: 'Agree',
        reason: 'The example check may omit a boundary.',
        evidence: { label: 'Verifier observation A', href: 'https://example.invalid/verifier-a' },
      },
      {
        id: 'example-naming',
        title: 'Clarify a name',
        vote: 'Agree',
        reason: 'The example name is ambiguous.',
        evidence: null,
      },
    ],
  },
  {
    name: 'Assessment B',
    status: 'Running',
    policyDecision: null,
    findings: [
      {
        id: 'example-boundary',
        title: 'Check an access boundary',
        vote: 'Disagree',
        reason: 'The example includes a separate guard.',
        evidence: { label: 'Verifier observation B', href: '#verifier-b' },
      },
      {
        id: 'example-retry',
        title: 'Consider retry handling',
        vote: 'Abstain',
        reason: 'The example lacks enough context.',
        evidence: null,
      },
    ],
  },
];

describe('renderComparisonMarkdown', () => {
  it('marks output as synthetic and separates model assessments from policy decisions', () => {
    const markdown = renderComparisonMarkdown(baseAssessments);

    expect(markdown).toContain('Synthetic preview data only.');
    expect(markdown).toContain('### Policy decisions');
    expect(markdown).toContain('separate from policy decisions');
    expect(markdown).toContain('| Assessment | Status | Policy decision |');
    expect(markdown).toContain('| Assessment A | Completed | Human review requested |');
    expect(markdown).toContain('| Assessment B | Running | Policy decision unavailable |');
    expect(markdown).toContain('### Findings comparison');
    expect(markdown).toContain('Assessment A (model vote)');
    expect(markdown).toContain('Assessment B (model vote)');
  });

  it('aligns findings by identity, preserves distinct votes, and flags disagreements', () => {
    const markdown = renderComparisonMarkdown(baseAssessments);

    expect(markdown).toContain('example-boundary');
    expect(markdown).toContain('Overlap · Disagreement');
    expect(markdown).toContain('Vote: Agree');
    expect(markdown).toContain('Vote: Disagree');
    expect(markdown).toContain('Vote: Abstain');
    expect(markdown).toContain('Only in Assessment A');
    expect(markdown).toContain('Only in Assessment B');
  });

  it('keeps same-title findings distinct when their identities differ', () => {
    const pair: [Assessment, Assessment] = [
      {
        name: 'Alpha',
        status: 'Completed',
        policyDecision: 'Needs review',
        findings: [
          {
            id: 'alpha-only',
            title: 'Same title',
            vote: 'Agree',
            reason: 'Alpha reason',
            evidence: null,
          },
        ],
      },
      {
        name: 'Beta',
        status: 'Completed',
        policyDecision: 'Needs review',
        findings: [
          {
            id: 'beta-only',
            title: 'Same title',
            vote: 'Agree',
            reason: 'Beta reason',
            evidence: null,
          },
        ],
      },
    ];

    const markdown = renderComparisonMarkdown(pair);

    expect(markdown).toContain('| alpha-only | Only in Alpha |');
    expect(markdown).toContain('| beta-only | Only in Beta |');
    expect(markdown).not.toContain('Overlap');
  });

  it('does not flag equal votes as a disagreement', () => {
    const same = structuredClone(baseAssessments);
    same[1].findings[0]!.vote = 'Agree';

    const markdown = renderComparisonMarkdown(same);

    expect(markdown).toContain('Overlap');
    expect(markdown).not.toContain('Disagreement');
  });

  it('distinguishes incomplete running assessments from absent completed findings', () => {
    const markdown = renderComparisonMarkdown(baseAssessments);

    expect(markdown).toContain('Not yet reported; assessment is incomplete');
    expect(markdown).toContain('Not reported');
  });

  it('handles missing or blank policy decisions and empty findings', () => {
    const empty: [Assessment, Assessment] = [
      { name: 'One', status: 'Completed', policyDecision: '   ', findings: [] },
      { name: 'Two', status: 'Running', policyDecision: null, findings: [] },
    ];

    const markdown = renderComparisonMarkdown(empty);

    expect(markdown).toContain('| One | Completed | Policy decision unavailable |');
    expect(markdown).toContain('| Two | Running | Policy decision unavailable |');
    expect(markdown).toContain('No findings reported.');
  });

  it('omits evidence destinations and raw evidence labels pending disclosure approval', () => {
    const pair = structuredClone(baseAssessments);
    pair[0].findings[0]!.evidence = {
      label: 'RAW_EVIDENCE_SECRET_STACK_TRACE',
      href: 'https://internal.example.invalid/evidence/123',
    };
    pair[1].findings[0]!.evidence = {
      label: 'Verifier observation B',
      href: '#verifier-b',
    };

    const markdown = renderComparisonMarkdown(pair);

    expect(markdown).toContain(
      'Evidence: Present (destination omitted pending disclosure approval)',
    );
    expect(markdown).toContain('Evidence: Unavailable');
    expect(markdown).not.toContain('RAW_EVIDENCE_SECRET_STACK_TRACE');
    expect(markdown).not.toContain('https://internal.example.invalid/evidence/123');
    expect(markdown).not.toContain('Verifier observation B');
    expect(markdown).not.toContain('#verifier-b');
  });

  it('produces identical deterministic output for reordered rows without mutating inputs', () => {
    const reversed: [Assessment, Assessment] = [
      {
        ...baseAssessments[0],
        findings: [...baseAssessments[0].findings].reverse(),
      },
      {
        ...baseAssessments[1],
        findings: [...baseAssessments[1].findings].reverse(),
      },
    ];
    const snapshot = structuredClone(reversed);

    const first = renderComparisonMarkdown(baseAssessments);
    const second = renderComparisonMarkdown(reversed);
    const third = renderComparisonMarkdown(baseAssessments);

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(reversed).toEqual(snapshot);
  });

  it('sanitizes markup, mentions, links, references, table delimiters, and line breaks', () => {
    const unsafe: [Assessment, Assessment] = [
      {
        name: 'Alpha | <script>alert(1)</script> @team\nline2',
        status: 'Completed',
        policyDecision: 'Approve [click](https://evil.example) #42\r\n| injected |',
        findings: [
          {
            id: 'f-1 | @owner\n#99',
            title: '<img src=x onerror=alert(1)> **bold**\u2028next',
            vote: 'Agree',
            reason:
              'See https://evil.example/path javascript:alert(1) GH-123 @octocat | col |\n```js\nboom()\n```',
            evidence: null,
          },
        ],
      },
      {
        name: 'Beta',
        status: 'Running',
        policyDecision: null,
        findings: [],
      },
    ];

    const markdown = renderComparisonMarkdown(unsafe);

    expect(markdown).not.toContain('<script>');
    expect(markdown).not.toContain('<img ');
    expect(markdown).not.toContain('https://evil.example');
    expect(markdown).not.toContain('javascript:alert(1)');
    expect(markdown).not.toMatch(/@(team|owner|octocat)/);
    expect(markdown).not.toMatch(/#(42|99)\b/);
    expect(markdown).not.toMatch(/GH-123\b/);
    expect(markdown).not.toContain('\r');
    expect(markdown).not.toContain('\u2028');
    expect(markdown).not.toContain('\u2029');
    expect(markdown).not.toContain('```');

    const tableLines = markdown.split('\n').filter((line) => line.startsWith('|'));
    expect(tableLines.length).toBeGreaterThanOrEqual(5);
    for (const line of tableLines) {
      const unescapedPipes = line.replace(/\\\|/g, '').match(/\|/g) ?? [];
      expect(unescapedPipes.length === 4 || unescapedPipes.length === 5).toBe(true);
    }
  });
});
