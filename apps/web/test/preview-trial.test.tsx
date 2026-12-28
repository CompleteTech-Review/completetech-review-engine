import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import TrialPage from '../app/dashboard-preview/trial/page';
import { TrialExample, type TrialData } from '../app/dashboard-preview/trial/trial-example';

const trial: TrialData = {
  name: 'Example',
  start: '2026-01-01T00:00:00.000Z',
  end: '2026-01-15T00:00:00.000Z',
  now: '2026-01-14T23:59:59.999Z',
  status: 'active',
};

function render(data: TrialData) {
  return renderToStaticMarkup(<TrialExample data={data} />);
}

describe('trial preview', () => {
  it('renders the fictional examples and return link', () => {
    const html = renderToStaticMarkup(<TrialPage />);
    expect(html).toContain('Example data only');
    expect(html).toContain('<h1>Marketplace trial preview</h1>');
    expect(html).toContain('href="/dashboard-preview"');
    for (const status of ['Active', 'Expired', 'Cancelled', 'Converted']) {
      expect(html).toContain(status);
    }
    expect(html).toContain('2026-01-15 00:00 UTC');
    expect(html).toContain('Conversion warning');
  });

  it('rounds a partial day up just before expiry and warns about conversion', () => {
    const html = render(trial);
    expect(html).toContain('1 day remaining');
    expect(html).toContain('Conversion warning');
  });

  it('rounds other partial days up', () => {
    expect(render({ ...trial, now: '2026-01-13T12:00:00.000Z' })).toContain('2 days remaining');
    expect(render({ ...trial, now: '2026-01-13T00:00:00.000Z' })).toContain('2 days remaining');
  });

  it('expires at the boundary and does not show an active countdown or warning', () => {
    const html = render({ ...trial, now: trial.end });
    expect(html).toContain('Expired');
    expect(html).not.toContain('remaining');
    expect(html).not.toContain('Conversion warning');
  });

  it.each(['cancelled', 'converted'] as const)(
    'shows %s without an active countdown or conversion warning',
    (status) => {
      const html = render({ ...trial, status });
      expect(html.toLowerCase()).toContain(status);
      expect(html).not.toContain('remaining');
      expect(html).not.toContain('Conversion warning');
    },
  );

  it.each([
    { now: 'not a date' },
    { start: '2026-02-30T00:00:00.000Z' },
    { end: '2026-01-15' },
    { end: '2026-01-14T00:00:00.000Z' },
    { now: '2025-12-31T23:59:59.999Z' },
  ])('does not calculate a countdown for invalid dates: %j', (change) => {
    const html = render({ ...trial, ...change });
    expect(html).toContain('Trial dates unavailable');
    expect(html).not.toContain('remaining');
    expect(html).not.toContain('Conversion warning');
  });
});
