import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PlanningPage from '../app/dashboard-preview/planning/page';

async function render(params: Record<string, string | string[]> = {}) {
  return renderToStaticMarkup(await PlanningPage({ searchParams: Promise.resolve(params) }));
}

describe('planning draft history preview', () => {
  it('distinguishes an approved older version from the unapproved current draft', async () => {
    const html = await render();
    expect(html).toContain('Example data only');
    expect(html).toContain('Current draft: version 2 (not approved)');
    expect(html).toContain('Approved draft: version 1');
    expect(html).toContain('Selected draft: version 2');
    expect(html).toContain('Requirements register');
    expect(html).toContain('Interview answer');
    expect(html).toContain('Proposed');
    expect(html).toContain('Verifier result');
    expect(html).toContain('Coverage gap');
    expect(html).toContain(
      '<td>REQ-03</td><td>Add export support</td><td>Specialist recommendation, round 2</td><td>Proposed</td>',
    );
    expect(html).toContain(
      '<td>REQ-02</td><td>Track catalog changes</td><td>Interview answer, round 2</td><td>Decided</td>',
    );
    expect(html).toContain(
      'Coverage gap: the decided requirement to track catalog changes has no task.',
    );
    expect(html).not.toContain('proposed export needs a task');
    expect(html).toContain('/dashboard-preview/planning?session=history&amp;version=1');
  });

  it('selects the retained approved draft and its own contents', async () => {
    const html = await render({ session: 'history', version: '1' });
    expect(html).toContain('Selected draft: version 1');
    expect(html).toContain('Selected version is approved');
    expect(html).toContain('Keep a searchable catalog');
    expect(html).not.toContain('Add export support');
    expect(html).toContain('Current draft: version 2 (not approved)');
    expect(html).toContain('aria-current="page"');
  });

  it('reports a session with no approved version', async () => {
    const html = await render({ session: 'unapproved' });
    expect(html).toContain('No draft has been approved');
    expect(html).toContain('Current draft: version 1 (not approved)');
    expect(html).not.toContain('Selected version is approved');
  });

  it('does not invent missing verifier evidence', async () => {
    const html = await render({ session: 'missing-verifier' });
    expect(html).toContain('No verifier result recorded for this draft');
    expect(html).not.toContain('Coverage gap');
  });

  it.each(['99', '01', '', ['1', '2']])('rejects invalid draft selection %s', async (version) => {
    const html = await render({ version });
    expect(html).toContain('Requested draft version is unavailable');
    expect(html).not.toContain('Selected draft:');
    expect(html).not.toContain('Selected version is approved');
  });

  it.each(['unknown', ['history', 'unapproved']])('rejects invalid session %s', async (session) => {
    const html = await render({ session });
    expect(html).toContain('Requested example session is unavailable');
    expect(html).not.toContain('Selected draft:');
  });
});
