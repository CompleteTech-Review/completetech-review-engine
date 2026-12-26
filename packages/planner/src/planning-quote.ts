/** Quote an explicitly planned interview duration in whole minutes under ADR 0006. */
export function calculatePlanningQuote(interviewMinutes: number): Readonly<{
  interviewMinutes: number;
  planningUnits: number;
}> {
  if (!Number.isSafeInteger(interviewMinutes) || interviewMinutes <= 0) {
    throw new RangeError('interviewMinutes must be a positive safe integer');
  }
  const planningUnits =
    interviewMinutes <= 15 ? 1 : interviewMinutes <= 30 ? 2 : interviewMinutes <= 60 ? 3 : 4;
  return Object.freeze({ interviewMinutes, planningUnits });
}

/** Prepare the quote for a session-start comment; this function does not post it. */
export function renderPlanningSessionStartComment(interviewMinutes: number): string {
  const quote = calculatePlanningQuote(interviewMinutes);
  const unit = quote.planningUnits === 1 ? 'unit' : 'units';
  return (
    `Planned interview: ${quote.interviewMinutes} minutes. Quote: ${quote.planningUnits} planning ${unit}.\n\n` +
    'The quote includes specialist rounds, one verifier pass and one approved write. ' +
    'A rewrite after a new draft version costs one additional planning unit. Unused units are not charged.'
  );
}
