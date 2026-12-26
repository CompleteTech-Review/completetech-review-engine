import { presentReviewQuote, type ReviewUnitCalculationV1 } from '@ctr/core';

/** Displays supplied quote data; the caller must obtain and authorize it for the current head. */
export function ReviewQuote({
  quote,
  maxChangedLinesAuto,
}: {
  quote: ReviewUnitCalculationV1;
  maxChangedLinesAuto: number;
}) {
  const presentation = presentReviewQuote(quote, maxChangedLinesAuto);
  return (
    <section aria-label={presentation.title}>
      <h2>{presentation.title}</h2>
      <p>{presentation.summary}</p>
    </section>
  );
}
