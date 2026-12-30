import type { PlanningSession } from './planning-interview.js';
import { decidePlanningUnitAccounting } from './planning-unit-accounting.js';
import { calculatePlanningQuote, renderPlanningSessionStartComment } from './planning-quote.js';
import { renderSessionOpeningComment } from './session-opening-comment.js';

/** Render one offline session opening and its base reservation intent. */
export function renderPlannerOpeningQuote(
  answers: unknown,
  session: PlanningSession,
  interviewMinutes: number,
): Readonly<{
  comment: string;
  quote: ReturnType<typeof calculatePlanningQuote>;
  reservationIntent: ReturnType<typeof decidePlanningUnitAccounting>[number];
}> {
  const quote = calculatePlanningQuote(interviewMinutes);
  const accounting = decidePlanningUnitAccounting({
    scope: {
      tenantId: session.tenantId,
      repositoryId: session.repositoryId,
      sessionKey: session.sessionKey,
    },
    quoteUnits: quote.planningUnits,
    rewrites: [],
  });
  const reservationIntent = accounting[0];
  if (!reservationIntent || reservationIntent.kind !== 'reserve') {
    throw new Error('Expected a base planning-unit reservation intent');
  }
  return Object.freeze({
    comment: `${renderSessionOpeningComment(answers, session)}\n\n${renderPlanningSessionStartComment(interviewMinutes)}`,
    quote,
    reservationIntent,
  });
}
