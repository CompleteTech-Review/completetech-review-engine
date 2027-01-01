import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Comparison, type Assessment } from '../app/dashboard-preview/comparison/comparison';
import { alignAssessments } from '../app/dashboard-preview/comparison/alignment';
import { renderComparisonMarkdown } from '../app/dashboard-preview/comparison/markdown';

const fixture: [Assessment, Assessment] = [
  {
    name: 'Reviewer',
    status: 'Completed',
    policyDecision: 'Review',
    findings: [
      { id: 'duplicate', title: 'Zulu duplicate', vote: 'Agree', reason: 'First', evidence: null },
      {
        id: 'duplicate',
        title: 'Alpha duplicate',
        vote: 'Abstain',
        reason: 'Second',
        evidence: { label: 'Private label', href: 'https://example.invalid/private' },
      },
      {
        id: 'completed-only',
        title: 'Completed only',
        vote: 'Agree',
        reason: 'Present',
        evidence: null,
      },
      { id: 'shared', title: 'Shared', vote: 'Disagree', reason: 'Shared reason', evidence: null },
    ],
  },
  {
    name: 'Reviewer',
    status: 'Running',
    policyDecision: null,
    findings: [
      {
        id: 'duplicate',
        title: 'Beta duplicate',
        vote: 'Disagree',
        reason: 'Third',
        evidence: null,
      },
      { id: 'shared', title: 'Shared', vote: 'Abstain', reason: 'Other vote', evidence: null },
      { id: 'unique', title: 'Unique', vote: 'Agree', reason: 'No evidence', evidence: null },
    ],
  },
];

function renderedRows(assessments: [Assessment, Assessment]) {
  const doc = new JSDOM(renderToStaticMarkup(<Comparison assessments={assessments} />)).window
    .document;
  return [...doc.querySelectorAll('article')].map((row) =>
    row.textContent?.replace(/\s+/g, ' ').trim(),
  );
}

describe('comparison identity parity', () => {
  it('validates finding identities independently for both assessments', () => {
    const invalid: Assessment = {
      ...fixture[0],
      findings: [{ ...fixture[0].findings[0]!, id: '' }],
    };

    expect(() => alignAssessments([invalid, fixture[1]])).toThrow('Assessment 1');
    expect(() => alignAssessments([fixture[0], invalid])).toThrow('Assessment 2');
  });

  it('keeps duplicate identities explicit and renders the same alignment and overlap as Markdown', () => {
    const rows = renderedRows(fixture);
    const markdown = renderComparisonMarkdown(fixture);
    const row = (id: string) => rows.find((item) => item?.includes(`Finding identity: ${id}`));

    expect(rows).toHaveLength(4);
    expect(row('duplicate')).toContain('Ambiguous identity');
    expect(row('duplicate')).toContain('Alpha duplicate');
    expect(row('duplicate')).toContain('Zulu duplicate');
    expect(row('duplicate')).toContain('Beta duplicate');
    expect(row('shared')).toContain('Overlap · Disagreement');
    expect(row('completed-only')).toContain('Only in Reviewer');
    expect(row('completed-only')).toContain('Not yet reported; assessment is incomplete');
    expect(markdown).toContain('Ambiguous identity');
    expect(markdown).toContain('Alpha duplicate');
    expect(markdown).toContain('Zulu duplicate');
    expect(markdown).toContain('Beta duplicate');
    expect(markdown).toContain('Overlap · Disagreement');
    expect(markdown).toContain('Only in Reviewer');
    expect(markdown).not.toContain('https://example.invalid/private');
    expect(markdown).not.toContain('Private label');
    expect(markdown).toContain(
      'Evidence: Present (destination omitted pending disclosure approval)',
    );
    expect(markdown).toContain('Evidence: Unavailable');
    expect(markdown).toContain('Not yet reported; assessment is incomplete');
    expect(markdown).toContain('Vote: Abstain');
  });

  it('keeps reviewer columns distinct when names match and produces stable rows for shuffled inputs', () => {
    const reversed: [Assessment, Assessment] = fixture.map((assessment) => ({
      ...assessment,
      findings: [...assessment.findings].reverse(),
    })) as [Assessment, Assessment];
    const htmlRows = renderedRows(fixture);
    const shuffledHtmlRows = renderedRows(reversed);
    const markdownRows = renderComparisonMarkdown(fixture)
      .split('\n')
      .filter((line) =>
        ['duplicate', 'completed-only', 'shared', 'unique'].some((id) =>
          line.startsWith(`| ${id} |`),
        ),
      );
    const shuffledMarkdownRows = renderComparisonMarkdown(reversed)
      .split('\n')
      .filter((line) =>
        ['duplicate', 'completed-only', 'shared', 'unique'].some((id) =>
          line.startsWith(`| ${id} |`),
        ),
      );

    expect(shuffledHtmlRows).toEqual(htmlRows);
    expect(shuffledMarkdownRows).toEqual(markdownRows);
    expect(
      renderToStaticMarkup(<Comparison assessments={fixture} />).match(/<h4>Reviewer<\/h4>/g),
    ).toHaveLength(8);
  });
});
