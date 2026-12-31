import { calculateSnapshotReviewUnitsV1 } from '@ctr/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReviewPage from '../app/dashboard-preview/review/page';
import QueuedReviewPage, {
  QueuedReviewEstimate,
  type QueuedEstimateFixture,
} from '../app/dashboard-preview/review/queued/page';

function fixture(
  files: readonly { additions: number; deletions: number }[],
  maxChangedLinesAuto: number,
): QueuedEstimateFixture {
  const head = 'fixture-head-123';
  return {
    currentHead: head,
    snapshot: { head, files, presetDepthFactor: 2 },
    quote: {
      head,
      calculation: calculateSnapshotReviewUnitsV1(files, 2),
    },
    automaticLimit: { head, maxChangedLinesAuto },
  };
}

describe('queued review estimate preview', () => {
  it('renders a quote at the automatic limit without requiring a trigger', () => {
    const html = renderToStaticMarkup(
      <QueuedReviewEstimate fixture={fixture([{ additions: 7, deletions: 3 }], 10)} />,
    );
    expect(html).toContain('20 review units');
    expect(html).toContain('within the automatic review size limit');
    expect(html).toContain('Full review is within the illustrative automatic size limit.');
  });

  it('requires an explicit trigger above the automatic limit before steps run', () => {
    const html = renderToStaticMarkup(
      <QueuedReviewEstimate fixture={fixture([{ additions: 8, deletions: 3 }], 10)} />,
    );
    expect(html).toContain('22 review units');
    expect(html).toContain('explicit trigger');
    expect(html).toContain('Full review needs an explicit trigger before any review steps run.');
    expect(html).toContain('No review steps have run.');
  });

  it('counts deletion-only changes through the snapshot calculation', () => {
    const html = renderToStaticMarkup(
      <QueuedReviewEstimate fixture={fixture([{ additions: 0, deletions: 9 }], 9)} />,
    );
    expect(html).toContain('18 review units');
    expect(html).toContain('9 changed lines');
    expect(html).toContain('within the automatic review size limit');
  });

  it('renders unavailable when the snapshot, quote, or limit is bound to another head', () => {
    const stale = fixture([{ additions: 4, deletions: 1 }], 10);
    stale.automaticLimit.head = 'different-head';
    expect(renderToStaticMarkup(<QueuedReviewEstimate fixture={stale} />)).toContain(
      'Queued review estimate unavailable',
    );
  });

  it('renders unavailable for an inconsistent quote', () => {
    const inconsistent = fixture([{ additions: 4, deletions: 1 }], 10);
    inconsistent.quote.calculation = { ...inconsistent.quote.calculation, reviewUnits: 999 };
    expect(renderToStaticMarkup(<QueuedReviewEstimate fixture={inconsistent} />)).toContain(
      'Queued review estimate unavailable',
    );
  });

  it('keeps the existing review preview and exposes the queued example from both pages', () => {
    const existing = renderToStaticMarkup(<ReviewPage />);
    expect(existing).toContain('Pull request review preview');
    expect(existing).toContain('Workflow stages');
    expect(existing).toContain('View queued review estimate');
    const queued = renderToStaticMarkup(<QueuedReviewPage />);
    expect(queued).toContain('Queued review preview');
    expect(queued).toContain('Example data only');
  });
});
