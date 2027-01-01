import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReviewQuote } from '../app/_components/review-quote';

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../fixtures/review/queued-quote-surface-parity-v1.json', import.meta.url),
    ),
    'utf8',
  ),
) as {
  maxChangedLinesAuto: number;
  cases: {
    name: string;
    quote: {
      formulaVersion: 1;
      additions: number;
      deletions: number;
      presetDepthFactor: number;
      reviewUnits: number;
    };
    title: string;
    summary: string;
    text: string;
  }[];
};

describe('dashboard review quote surface parity', () => {
  it.each(fixture.cases)('renders independently specified quote for $name', (example) => {
    const html = renderToStaticMarkup(
      <ReviewQuote quote={example.quote} maxChangedLinesAuto={fixture.maxChangedLinesAuto} />,
    );

    expect(html).toContain(`<section aria-label="${example.title}">`);
    expect(html).toContain(`<h2>${example.title}</h2>`);
    expect(html).toContain(`<p>${example.summary}</p>`);
  });

  it('refuses inconsistent units instead of rendering a quote', () => {
    const inconsistent = { ...fixture.cases[2]!.quote, reviewUnits: 21 };
    expect(() =>
      renderToStaticMarkup(
        <ReviewQuote quote={inconsistent} maxChangedLinesAuto={fixture.maxChangedLinesAuto} />,
      ),
    ).toThrow('Inconsistent review quote');
  });
});
