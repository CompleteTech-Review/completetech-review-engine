/**
 * Locale-independent codepoint ordering. Decision and persisted-output ordering must
 * not depend on the host locale, so use this instead of `localeCompare` wherever the
 * order affects a decision, a vote summary or a rendered review.
 */
export function compareCodepoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
