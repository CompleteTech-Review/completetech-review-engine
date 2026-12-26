import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ReviewOutcomes,
  type ReviewOutcomesData,
} from '../app/dashboard-preview/review/review-outcomes';

const data: ReviewOutcomesData = {
  findings: [
    { id: 'a', title: 'High advisory', severity: 'high', blocking: false },
    { id: 'b', title: 'Info blocks', severity: 'info', blocking: true },
    { id: 'c', title: 'High blocks first', severity: 'high', blocking: true },
    { id: 'd', title: 'High blocks second', severity: 'high', blocking: true },
    { id: 'e', title: 'Blocker advisory', severity: 'blocker', blocking: false },
  ],
  reviewUnits: 42,
  currency: 'USD',
  estimatedMicros: 1234567,
  actualMicros: 2000000,
};

describe('review outcomes', () => {
  it('renders the fictional default fixture', () => {
    const html = renderToStaticMarkup(<ReviewOutcomes />);
    expect(html).toContain('Check an authorization boundary');
  });

  it('groups supplied decisions first, sorts by severity and preserves ties without mutation', () => {
    const html = renderToStaticMarkup(<ReviewOutcomes data={data} />);
    const titles = [
      'High blocks first',
      'High blocks second',
      'Info blocks',
      'Blocker advisory',
      'High advisory',
    ];
    expect(titles.every((title) => html.includes(title))).toBe(true);
    expect(titles.map((title) => html.indexOf(title))).toEqual(
      [...titles.map((title) => html.indexOf(title))].sort((a, b) => a - b),
    );
    expect(html).toContain('info — Blocking');
    expect(html).toContain('blocker — Nonblocking');
    expect(html).toContain('42 review units');
    expect(html).toContain('USD 1.234567');
    expect(html).toContain('USD 2.000000');
    expect(data.findings[0]?.id).toBe('a');
  });

  it('shows an empty state and unavailable actual cost', () => {
    const html = renderToStaticMarkup(
      <ReviewOutcomes data={{ ...data, findings: [], actualMicros: null }} />,
    );
    expect(html).toContain('No findings');
    expect(html).toContain('Unavailable');
    expect(html).toContain('USD 1.234567');
  });

  it('shows zero actual cost as a readable monetary amount', () => {
    const html = renderToStaticMarkup(<ReviewOutcomes data={{ ...data, actualMicros: 0 }} />);
    expect(html).toContain('USD 0.000000');
    expect(html).not.toContain('Unavailable');
  });
});
