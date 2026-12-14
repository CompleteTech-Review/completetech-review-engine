/** Complete, sanitized counts for a single window, already classified by the caller.
 * Availability counts cover eligible POST webhook ingress only; 4xx and other routes
 * are excluded. Acknowledgement counts cover accepted 2xx/ok webhook observations.
 * Collection, export loss and cumulative counter resets are outside this function.
 */
export interface WindowCounts {
  successful: number;
  serverErrors: number;
  disconnects: number;
  acknowledgedWithin8Seconds: number;
  acceptedAcknowledgements: number;
}

export function summarizeWindowCounts(counts: WindowCounts): {
  processAvailability: number | null;
  acknowledgementWithin8Seconds: number | null;
} {
  if (
    ![
      counts.successful,
      counts.serverErrors,
      counts.disconnects,
      counts.acknowledgedWithin8Seconds,
      counts.acceptedAcknowledgements,
    ].every((count) => Number.isSafeInteger(count) && count >= 0)
  ) {
    throw new RangeError('Counts must be nonnegative safe integers');
  }
  const total = counts.successful + counts.serverErrors + counts.disconnects;
  if (
    !Number.isSafeInteger(total) ||
    counts.acknowledgedWithin8Seconds > counts.acceptedAcknowledgements
  ) {
    throw new RangeError('Inconsistent window counts');
  }
  return {
    processAvailability: total === 0 ? null : counts.successful / total,
    acknowledgementWithin8Seconds:
      counts.acceptedAcknowledgements === 0
        ? null
        : counts.acknowledgedWithin8Seconds / counts.acceptedAcknowledgements,
  };
}
