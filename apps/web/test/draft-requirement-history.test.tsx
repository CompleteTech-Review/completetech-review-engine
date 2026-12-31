import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import InterviewPage from '../app/dashboard-preview/interview/page';
import PlanningPage from '../app/dashboard-preview/planning/page';

async function planning(params: Record<string, string | string[]> = {}) {
  return renderToStaticMarkup(await PlanningPage({ searchParams: Promise.resolve(params) }));
}

async function interview(session?: string | string[]) {
  return renderToStaticMarkup(
    await InterviewPage({
      searchParams: Promise.resolve(session === undefined ? {} : { session }),
    }),
  );
}

describe('versioned example requirement register', () => {
  it('navigates directly to the exact requirement retained for an answer', async () => {
    const html = await interview();
    expect(html).toContain(
      '/dashboard-preview/planning?session=history&amp;version=2&amp;requirement=REQ-02#REQ-02',
    );
    const selected = await planning({ session: 'history', version: '2', requirement: 'REQ-02' });
    expect(selected).toContain('Selected draft: version 2');
    expect(selected).toContain('id="REQ-02"');
    expect(selected).toContain('Track catalog changes');
  });

  it('keeps requirement keys stable across reordered revisions that change text and status', async () => {
    const oldDraft = await planning({ session: 'history', version: '1' });
    const revisedDraft = await planning({ session: 'history', version: '2' });
    expect(oldDraft).toContain('<td>REQ-01</td><td>Keep a searchable catalog</td>');
    expect(revisedDraft).toContain('<td>REQ-02</td><td>Track catalog changes</td>');
    expect(revisedDraft).toContain('<td>REQ-01</td><td>Support catalog search by name</td>');
    expect(revisedDraft).toContain('<td>Proposed</td>');
    expect(revisedDraft.indexOf('REQ-02')).toBeLessThan(revisedDraft.indexOf('REQ-01'));
  });

  it('scopes matching version numbers to their own sessions and register entries', async () => {
    const html = await interview('unapproved');
    expect(html).toContain(
      '/dashboard-preview/planning?session=unapproved&amp;version=1&amp;requirement=REQ-01#REQ-01',
    );
    const selected = await planning({ session: 'unapproved', version: '1', requirement: 'REQ-01' });
    expect(selected).toContain('Find entries by category');
    expect(selected).not.toContain('Keep a searchable catalog');
  });

  it('preserves the older approval when a newer draft is selected directly', async () => {
    const html = await planning({ session: 'history', version: '2', requirement: 'REQ-01' });
    expect(html).toContain('Approved draft: version 1');
    expect(html).toContain('Selected version is not approved');
    expect(html).toContain('id="REQ-01"');
  });

  it('handles unavailable answers and unavailable requirement targets', async () => {
    const missingAnswer = await interview('missing-verifier');
    expect(missingAnswer).toContain('No answer recorded');
    expect(missingAnswer).toContain('No draft requirement linked');
    const invalid = await planning({ session: 'history', version: '2', requirement: 'REQ-99' });
    expect(invalid).toContain('Requested requirement is unavailable in this draft');
    expect(invalid).toContain('Selected draft: version 2');
  });
});
