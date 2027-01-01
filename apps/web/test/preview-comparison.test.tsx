import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import postcss from 'postcss';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ComparisonPage from '../app/dashboard-preview/comparison/page';
import { Comparison, type Assessment } from '../app/dashboard-preview/comparison/comparison';

const assessments: [Assessment, Assessment] = [
  {
    name: 'Alpha',
    status: 'Completed',
    policyDecision: 'Needs review',
    findings: [
      {
        id: 'shared',
        title: 'Shared concern',
        vote: 'Agree',
        reason: 'Alpha reason',
        evidence: { label: 'Verifier A', href: '#proof-a' },
      },
      { id: 'alpha', title: 'Same title', vote: 'Agree', reason: 'Alpha only', evidence: null },
    ],
  },
  {
    name: 'Beta',
    status: 'Running',
    policyDecision: null,
    findings: [
      {
        id: 'shared',
        title: 'Shared concern',
        vote: 'Disagree',
        reason: 'Beta reason',
        evidence: null,
      },
      { id: 'beta', title: 'Same title', vote: 'Abstain', reason: 'Beta only', evidence: null },
    ],
  },
];

describe('comparison preview', () => {
  it('identifies overlaps by identity and keeps same-title unique findings distinct', () => {
    const doc = new JSDOM(renderToStaticMarkup(<Comparison assessments={assessments} />)).window
      .document;
    const rows = [...doc.querySelectorAll('article')];
    const row = (id: string) =>
      rows.find((item) => item.textContent?.includes(`Finding identity: ${id}`));
    expect(rows).toHaveLength(3);
    expect(row('shared')?.textContent).toContain('Overlap');
    expect(row('shared')?.textContent).toContain('Disagreement');
    expect(row('shared')?.textContent).toContain('Alpha reason');
    expect(row('shared')?.textContent).toContain('Beta reason');
    expect(row('shared')?.querySelector('a')?.getAttribute('href')).toBe('#proof-a');
    expect(row('shared')?.textContent).toContain('Verifier evidence unavailable');
    expect(row('alpha')?.textContent).toContain('Only in Alpha');
    expect(row('beta')?.textContent).toContain('Only in Beta');
    expect(row('alpha')?.textContent).toContain('Same title');
    expect(row('beta')?.textContent).toContain('Same title');
  });

  it('labels each assessment within each finding and distinguishes incomplete work from absence', () => {
    const doc = new JSDOM(renderToStaticMarkup(<Comparison assessments={assessments} />)).window
      .document;
    const rows = [...doc.querySelectorAll('article')];
    const shared = rows.find((item) => item.textContent?.includes('Finding identity: shared'));
    const alpha = rows.find((item) => item.textContent?.includes('Finding identity: alpha'));
    const beta = rows.find((item) => item.textContent?.includes('Finding identity: beta'));
    expect(shared?.querySelectorAll('h4')[0]?.textContent).toBe('Alpha');
    expect(shared?.querySelectorAll('h4')[1]?.textContent).toBe('Beta');
    expect(alpha?.textContent).toContain('Not yet reported; assessment is incomplete');
    expect(beta?.textContent).toContain('Not reported');
    expect(doc.body.textContent).toContain('Model vote');
    expect(doc.body.textContent).toContain('Policy decision');
    expect(doc.body.textContent).toContain('Policy decision unavailable');
    expect(doc.body.textContent).toContain('Running');
  });

  it('does not call equal votes a disagreement and handles no findings', () => {
    const same = structuredClone(assessments);
    same[1].findings[0]!.vote = 'Agree';
    expect(renderToStaticMarkup(<Comparison assessments={same} />)).not.toContain('Disagreement');
    same[0].findings = [];
    same[1].findings = [];
    expect(renderToStaticMarkup(<Comparison assessments={same} />)).toContain(
      'No findings reported',
    );
  });

  it('fits two finding panels in the desktop shell and stacks them on narrow screens', () => {
    const css = postcss.parse(
      readFileSync(
        new URL('../app/dashboard-preview/comparison/comparison.module.css', import.meta.url),
        'utf8',
      ),
    );
    const columns = css.nodes.find((node) => node.type === 'rule' && node.selector === '.columns');
    expect(columns?.type).toBe('rule');
    if (columns?.type !== 'rule') throw new Error('Missing comparison columns');
    const declarations = Object.fromEntries(
      columns.nodes.filter((node) => node.type === 'decl').map((node) => [node.prop, node.value]),
    );
    const tracks = /^repeat\(auto-fit, minmax\(min\(100%, ([\d.]+)rem\), 1fr\)\)$/.exec(
      declarations['grid-template-columns'] ?? '',
    );
    expect(declarations.display).toBe('grid');
    expect(tracks).not.toBeNull();
    expect(declarations.gap).toBe('1rem');
    const minimum = Number(tracks![1]) * 16;
    // 46rem shell, less its padding and the finding's padding and borders.
    const desktopWidth = (46 - 3 - 2) * 16 - 2;
    expect(2 * minimum + 16).toBeLessThanOrEqual(desktopWidth);
    // At 320px the shell and finding are too narrow for two minimum tracks.
    const mobileWidth = 320 - (3 + 2) * 16 - 2;
    expect(2 * minimum + 16).toBeGreaterThan(mobileWidth);
  });

  it('renders the example notice, headings and return link on the route', () => {
    const doc = new JSDOM(renderToStaticMarkup(<ComparisonPage />)).window.document;
    expect(doc.querySelector('h1')?.textContent).toContain('comparison');
    expect(doc.body.textContent).toContain('Example data only');
    expect(doc.querySelector('a[href="/dashboard-preview"]')?.textContent).toContain('Return');
    expect(doc.querySelectorAll('article').length).toBeGreaterThan(0);
  });
});
