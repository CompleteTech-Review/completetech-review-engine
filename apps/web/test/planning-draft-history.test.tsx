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
      '<td>Add export support</td><td>Specialist recommendation, round 2</td><td>Proposed</td>',
    );
    expect(html).toContain(
      '<td>Track catalog changes</td><td>Interview answer, round 2</td><td>Decided</td>',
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
    expect(html).toContain('Recorded receipt: complete');
    expect(html).toContain('3 recorded objects');
    expect(html).toContain('2 ready');
    expect(html).toContain('Open example project for version 1');
  });

  it('reports a session with no approved version', async () => {
    const html = await render({ session: 'unapproved' });
    expect(html).toContain('No draft has been approved');
    expect(html).toContain('Current draft: version 1 (not approved)');
    expect(html).not.toContain('Selected version is approved');
    expect(html).not.toContain('Partial progress recorded');
    expect(html).not.toContain('3 recorded objects');
    expect(html).not.toContain('Open example project');
  });

  it('does not invent missing verifier evidence', async () => {
    const html = await render({ session: 'missing-verifier' });
    expect(html).toContain('No verifier result recorded for this draft');
    expect(html).not.toContain('Coverage gap');
  });

  it('shows partial progress without successful receipt counts or links', async () => {
    const html = await render({ session: 'partial' });
    expect(html).toContain('Partial progress recorded; no successful receipt is available');
    expect(html).not.toContain('recorded objects');
    expect(html).not.toContain(' ready');
    expect(html).not.toContain('Open example project');
  });

  it('does not let a prior version receipt attach to a newer unapproved draft', async () => {
    const html = await render();
    expect(html).toContain('Selected draft: version 2');
    expect(html).toContain('Receipt evidence conflicts with the selected session or version');
    expect(html).not.toContain('3 recorded objects');
    expect(html).not.toContain('Open example project');
  });

  it.each([
    ['conflicting', 'Receipt evidence conflicts with the selected session or version'],
    ['stale', 'Receipt evidence is stale for this content binding'],
    ['missing-verifier', 'Receipt evidence unavailable for this draft'],
  ])('withholds receipt details for %s evidence', async (session, message) => {
    const html = await render({ session });
    expect(html).toContain(message);
    expect(html).not.toContain('3 recorded objects');
    expect(html).not.toContain('7 recorded objects');
    expect(html).not.toContain('Open example project');
  });

  it.each(['99', '01', '', ['1', '2']])('rejects invalid draft selection %s', async (version) => {
    const html = await render({ version });
    expect(html).toContain('Requested draft version is unavailable');
    expect(html).not.toContain('Selected draft:');
    expect(html).not.toContain('Selected version is approved');
  });

  it('rejects repeated session parameters without showing receipt details', async () => {
    const html = await render({ session: ['history', 'unapproved'] });
    expect(html).toContain('Example planning sessions');
    expect(html).toContain('Requested example session is unavailable');
    expect(html).not.toContain('Recorded receipt: complete');
  });

  it('retains the interview navigation for a single session', async () => {
    const html = await render({ session: 'history' });
    expect(html).toContain('View interview preview');
  });

  it.each(['unknown', ['history', 'unapproved']])('rejects invalid session %s', async (session) => {
    const html = await render({ session });
    expect(html).toContain('Requested example session is unavailable');
    expect(html).not.toContain('Selected draft:');
  });
});
