import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Comparison,
  type Assessment,
  type Finding,
} from '../app/dashboard-preview/comparison/comparison';
import { renderComparisonMarkdown } from '../app/dashboard-preview/comparison/markdown';

function finding(id: string, reason: string, vote: Finding['vote'] = 'Agree'): Finding {
  return {
    id,
    title: 'Same title',
    vote,
    reason,
    evidence: { label: `Verifier ${reason}`, href: `#proof-${reason}` },
  };
}

function assessments(left: Finding[], right: Finding[]): [Assessment, Assessment] {
  return [
    { name: 'Alpha', status: 'Completed', policyDecision: 'Needs review', findings: left },
    { name: 'Beta', status: 'Running', policyDecision: null, findings: right },
  ];
}

function renderBoth(pair: [Assessment, Assessment]) {
  const before = structuredClone(pair);
  const html = renderToStaticMarkup(<Comparison assessments={pair} />);
  const markdown = renderComparisonMarkdown(pair);
  expect(pair).toEqual(before);
  return { html, markdown };
}

describe('finding alignment in the comparison preview and Markdown', () => {
  it('keeps first-seen and sorted order while pairing only matching IDs', () => {
    const pair = assessments(
      [finding('z', 'left'), finding('shared', 'guard')],
      [finding('Z', 'right', 'Abstain'), finding('shared', 'bypass', 'Disagree')],
    );
    const { html, markdown } = renderBoth(pair);
    const rows = [...new JSDOM(html).window.document.querySelectorAll('article')];
    expect(rows.map((row) => row.querySelector('p')?.textContent)).toEqual([
      'Finding identity: z',
      'Finding identity: shared',
      'Finding identity: Z',
    ]);
    expect(rows[0]?.textContent).toContain('Only in Alpha');
    expect(rows[0]?.textContent).toContain('Not yet reported; assessment is incomplete');
    expect(rows[2]?.textContent).toContain('Only in Beta');
    expect(rows[2]?.textContent).toContain('Not reported');
    expect(rows[1]?.textContent).toContain('Overlap · Disagreement');
    const panels = rows[1]!.querySelectorAll('section');
    expect(panels[0]?.textContent).toContain('Model vote: Agree');
    expect(panels[0]?.textContent).toContain('Reason: guard');
    expect(panels[1]?.textContent).toContain('Model vote: Disagree');
    expect(panels[1]?.textContent).toContain('Reason: bypass');
    expect([...rows[1]!.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '#proof-guard',
      '#proof-bypass',
    ]);

    const lines = markdown.split('\n').slice(-3);
    expect(lines[0]).toContain('| Z | Only in Beta | Not reported | Vote: Abstain');
    expect(lines[1]).toMatch(
      /\| shared \| Overlap · Disagreement \| Vote: Agree.*Reason: guard.*\| Vote: Disagree.*Reason: bypass/,
    );
    expect(lines[2]).toContain('| z | Only in Alpha |');
    expect(lines[2]).toContain('| Not yet reported; assessment is incomplete |');
    expect(markdown).toContain('Evidence: Present');
    expect(markdown).not.toMatch(/Verifier |#proof-/);
    const reversed = assessments(pair[0].findings.toReversed(), pair[1].findings.toReversed());
    expect(renderBoth(reversed).markdown).toBe(markdown);
  });

  it('matches raw IDs even when distinct IDs have identical sanitized labels', () => {
    const { html, markdown } = renderBoth(
      assessments(
        [finding('same ', 'trailing'), finding('same', 'plain')],
        [finding('same', 'match'), finding(' same', 'leading')],
      ),
    );
    const rows = [...new JSDOM(html).window.document.querySelectorAll('article')];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('Only in Alpha');
    expect(rows[1]?.textContent).toMatch(/Overlap.*plain.*match/);
    expect(rows[2]?.textContent).toContain('Only in Beta');
    const lines = markdown.split('\n').filter((line) => line.startsWith('| same |'));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/Only in Beta.*leading/);
    expect(lines[1]).toMatch(/Overlap.*plain.*match/);
    expect(lines[2]).toMatch(/Only in Alpha.*trailing/);
    expect(markdown).not.toContain('Disagreement');
  });

  it('escapes a single-sided assessment name in the marker for each format', () => {
    const pair = assessments([finding('single', 'example')], []);
    pair[0].name = 'Alpha <b>team</b> | @example';
    const { html, markdown } = renderBoth(pair);
    expect(html).toContain('Only in Alpha &lt;b&gt;team&lt;/b&gt; | @example');
    expect(markdown).toContain('| single | Only in Alpha');
    expect(markdown).not.toMatch(/<b>|@example/);
  });

  it.each([0, 1] as const)(
    'withholds the comparison for repeated IDs on side %i in either order',
    (side) => {
      const first = finding('ambiguous', 'original');
      const second = finding('ambiguous', 'conflicting', 'Disagree');
      const pair = assessments([finding('ambiguous', 'peer')], [finding('ambiguous', 'peer')]);
      pair[side].findings = [first, finding('other', 'unrelated'), second];
      const output = renderBoth(pair);
      pair[side].findings.reverse();
      expect(renderBoth(pair)).toEqual(output);
      for (const text of [output.html, output.markdown]) {
        expect(text).toContain('Comparison unavailable');
        expect(text).toMatch(/duplicate finding/i);
        expect(text).not.toMatch(
          /ambiguous|Same title|original|conflicting|peer|unrelated|Agree|Disagree|Verifier|#proof-/,
        );
        expect(text).not.toMatch(/Overlap|Only in|No findings reported|<article|<a |\|/);
      }
    },
  );

  it('rejects even identical copies without an opposing finding', () => {
    const item = finding('repeat', 'copy');
    const { html, markdown } = renderBoth(assessments([], [item, { ...item }]));
    expect(html).toContain('Comparison unavailable');
    expect(markdown).toContain('Comparison unavailable');
  });
});
