import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import InterviewPage from '../app/dashboard-preview/interview/page';
import PlanningPage from '../app/dashboard-preview/planning/page';

async function interview(session?: string | string[]) {
  return renderToStaticMarkup(
    await InterviewPage({
      searchParams: Promise.resolve(session === undefined ? {} : { session }),
    }),
  );
}

describe('interview preview', () => {
  it('does not link an ambiguous planning session to the default interview', async () => {
    const planning = renderToStaticMarkup(
      await PlanningPage({
        searchParams: Promise.resolve({ session: ['unapproved', 'missing-verifier'] }),
      }),
    );
    expect(planning).toContain('Requested example session is unavailable');
    expect(planning).not.toContain('View interview preview');
    expect(planning).not.toContain('/dashboard-preview/interview');
  });

  it('links from planning and back to the same example session', async () => {
    const planning = renderToStaticMarkup(
      await PlanningPage({ searchParams: Promise.resolve({ session: 'unapproved' }) }),
    );
    expect(planning).toContain('/dashboard-preview/interview?session=unapproved');
    const html = await interview('unapproved');
    expect(html).toContain('/dashboard-preview/planning?session=unapproved');
    expect(html).toContain('Example data only');
    expect(html).toContain('No approval');
  });

  it('shows rounds, question owners, engagement changes and a draft requirement connection', async () => {
    const html = await interview();
    expect(html).toContain('Round 1');
    expect(html).toContain('Round 2');
    expect(html).toContain('Question owner:');
    expect(html).toContain('Specialist engagement');
    expect(html).toContain('Keep a searchable catalog');
    expect(html).toContain('Track catalog changes');
    expect(html).toContain('/dashboard-preview/planning?session=history&amp;version=2');
  });

  it('reports missing answers without inventing a draft connection', async () => {
    const html = await interview('missing-verifier');
    expect(html).toContain('No answer recorded');
    expect(html).toContain('No draft requirement linked');
  });

  it('scopes repeated question references to the selected session', async () => {
    const history = await interview('history');
    const unapproved = await interview('unapproved');
    expect(history).toContain('Question 1');
    expect(unapproved).toContain('Question 1');
    expect(history).toContain('Search the catalog by name');
    expect(unapproved).toContain('Find entries by category');
    expect(unapproved).not.toContain('Search the catalog by name');
  });

  it('escapes answer text as text', async () => {
    const html = await interview('unapproved');
    expect(html).toContain('&lt;script&gt;example&lt;/script&gt;');
    expect(html).not.toContain('<script>example</script>');
  });

  it.each(['unknown', '', ['history', 'unapproved']])('handles unknown session %s', async (id) => {
    const html = await interview(id);
    expect(html).toContain('Requested example session is unavailable');
    expect(html).not.toContain('Search the catalog by name');
  });
});
