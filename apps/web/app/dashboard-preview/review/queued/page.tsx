import {
  calculateSnapshotReviewUnitsV1,
  selectLargePrReviewMode,
  type ReviewUnitCalculationV1,
} from '@ctr/core';
import { ReviewQuote } from '../../../_components/review-quote';

export type QueuedEstimateFixture = {
  currentHead: string;
  snapshot: {
    head: string;
    presetDepthFactor: number;
    files: readonly { additions: number; deletions: number }[];
  };
  quote: { head: string; calculation: ReviewUnitCalculationV1 };
  automaticLimit: { head: string; maxChangedLinesAuto: number };
};

const queuedFixture: QueuedEstimateFixture = {
  currentHead: 'queued-head-8c14a2',
  snapshot: {
    head: 'queued-head-8c14a2',
    presetDepthFactor: 2,
    files: [
      { additions: 18, deletions: 4 },
      { additions: 7, deletions: 2 },
    ],
  },
  quote: {
    head: 'queued-head-8c14a2',
    calculation: {
      formulaVersion: 1,
      additions: 25,
      deletions: 6,
      presetDepthFactor: 2,
      reviewUnits: 62,
    },
  },
  // Illustrative fixture input; this is not a production default.
  automaticLimit: { head: 'queued-head-8c14a2', maxChangedLinesAuto: 30 },
};

export function QueuedReviewEstimate({ fixture }: { fixture: QueuedEstimateFixture }) {
  let quote: ReviewUnitCalculationV1;
  let mode: 'summary-only' | 'full';
  try {
    if (
      fixture.snapshot.head !== fixture.currentHead ||
      fixture.quote.head !== fixture.currentHead ||
      fixture.automaticLimit.head !== fixture.currentHead
    ) {
      throw new Error('Estimate head mismatch');
    }
    const calculated = calculateSnapshotReviewUnitsV1(
      fixture.snapshot.files,
      fixture.snapshot.presetDepthFactor,
    );
    if (
      !Number.isSafeInteger(fixture.automaticLimit.maxChangedLinesAuto) ||
      fixture.automaticLimit.maxChangedLinesAuto < 0 ||
      Object.is(fixture.automaticLimit.maxChangedLinesAuto, -0)
    ) {
      throw new Error('Invalid illustrative automatic limit');
    }
    if (
      calculated.formulaVersion !== fixture.quote.calculation.formulaVersion ||
      calculated.additions !== fixture.quote.calculation.additions ||
      calculated.deletions !== fixture.quote.calculation.deletions ||
      calculated.presetDepthFactor !== fixture.quote.calculation.presetDepthFactor ||
      calculated.reviewUnits !== fixture.quote.calculation.reviewUnits
    ) {
      throw new Error('Estimate does not match snapshot');
    }
    quote = fixture.quote.calculation;
    mode = selectLargePrReviewMode({
      changedLines: calculated.additions + calculated.deletions,
      maxChangedLinesAuto: fixture.automaticLimit.maxChangedLinesAuto,
      explicitFullReview: false,
    });
  } catch {
    return (
      <section aria-label="Queued review estimate unavailable">
        <h2>Queued review estimate unavailable</h2>
        <p>The snapshot, quote, automatic limit, or head binding is stale or inconsistent.</p>
      </section>
    );
  }

  return (
    <section aria-label="Queued review">
      <h2>Queued review</h2>
      <p>Head: {fixture.currentHead}. No review steps have run.</p>
      <ReviewQuote quote={quote} maxChangedLinesAuto={fixture.automaticLimit.maxChangedLinesAuto} />
      <p>
        {mode === 'summary-only'
          ? 'Full review needs an explicit trigger before any review steps run.'
          : 'Full review is within the illustrative automatic size limit.'}
      </p>
    </section>
  );
}

export default function QueuedReviewPage() {
  return (
    <main className="shell">
      <h1>Queued review preview</h1>
      <p>Example data only. Counts and the automatic limit are illustrative fixture values.</p>
      <QueuedReviewEstimate fixture={queuedFixture} />
    </main>
  );
}
