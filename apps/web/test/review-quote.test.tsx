import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReviewQuote } from '../app/_components/review-quote';

describe('review quote', () => {
  it('renders the estimate and large pull request notice', () => {
    const html = renderToStaticMarkup(
      <ReviewQuote
        quote={{
          formulaVersion: 1,
          additions: 7,
          deletions: 3,
          presetDepthFactor: 2,
          reviewUnits: 20,
        }}
        maxChangedLinesAuto={9}
      />,
    );
    expect(html).toContain('20 review units');
    expect(html).toContain('explicit trigger');
  });
});
