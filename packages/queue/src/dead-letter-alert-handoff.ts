import type { ReceiveResult } from './index.js';

/** Hard upper bound matching a single bounded queue receive batch. */
export const MAX_DEAD_LETTER_BATCH_SIZE = 10;

export type DeadLetterReceiveOptions = {
  readonly maxMessages: number;
  readonly waitSeconds: number;
  readonly visibilitySeconds: number;
};

/**
 * Injected reader explicitly designated as observing a dead-letter queue.
 * Requiring `role: 'dead-letter'` prevents accidentally passing a source queue client.
 */
export type DeadLetterReader = {
  readonly role: 'dead-letter';
  receive(options: DeadLetterReceiveOptions, signal?: AbortSignal): Promise<ReceiveResult>;
};

export type DeadLetterObservation = {
  readonly observedCount: number;
  readonly decodedCount: number;
  readonly rejectedCount: number;
  readonly missingReceiptCount: number;
};

export type DeadLetterNotifier = (
  observation: DeadLetterObservation,
  signal?: AbortSignal,
) => Promise<void> | void;

export type DeadLetterAlertHandoffOptions = {
  readonly reader: DeadLetterReader;
  readonly notify: DeadLetterNotifier;
  readonly receive: DeadLetterReceiveOptions;
};

export type DeadLetterReadFailureReason = 'aborted' | 'invalid_response' | 'reader_error';
export type DeadLetterNotifyFailureReason = 'aborted' | 'notifier_error';

export type DeadLetterAlertHandoffResult =
  | {
      readonly status: 'empty';
      readonly observation: DeadLetterObservation;
    }
  | {
      readonly status: 'alerted';
      readonly observation: DeadLetterObservation;
    }
  | {
      readonly status: 'read_failed';
      readonly reason: DeadLetterReadFailureReason;
    }
  | {
      readonly status: 'notify_failed';
      readonly reason: DeadLetterNotifyFailureReason;
      readonly observation: DeadLetterObservation;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function hasReceipt(entry: Record<string, unknown>): boolean {
  return typeof entry.receipt === 'string' && entry.receipt.length > 0;
}

function summarizeBatch(raw: unknown, maxMessages: number): DeadLetterObservation | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.deliveries) || !Array.isArray(raw.rejected)) {
    return undefined;
  }

  const decodedCount = raw.deliveries.length;
  const rejectedCount = raw.rejected.length;
  const observedCount = decodedCount + rejectedCount;
  if (observedCount > maxMessages || observedCount > MAX_DEAD_LETTER_BATCH_SIZE) {
    return undefined;
  }

  let missingReceiptCount = 0;
  for (const delivery of raw.deliveries) {
    if (!isRecord(delivery)) return undefined;
    if (!hasReceipt(delivery)) missingReceiptCount += 1;
  }
  for (const entry of raw.rejected) {
    if (!isRecord(entry)) return undefined;
    if (!hasReceipt(entry)) missingReceiptCount += 1;
  }

  return Object.freeze({
    observedCount,
    decodedCount,
    rejectedCount,
    missingReceiptCount,
  });
}

/**
 * Perform a single offline observation pass against an explicitly designated
 * dead-letter reader and hand off only bounded counts when work is observed.
 *
 * This helper never forwards message bodies, reference IDs, receipts, or raw
 * error text. It does not delete messages, redrive them, schedule polling, or
 * configure AWS resources.
 */
export async function handoffDeadLetterAlert(
  options: DeadLetterAlertHandoffOptions,
  signal?: AbortSignal,
): Promise<DeadLetterAlertHandoffResult> {
  if (
    !isRecord(options) ||
    !isRecord(options.reader) ||
    options.reader.role !== 'dead-letter' ||
    typeof options.reader.receive !== 'function' ||
    typeof options.notify !== 'function' ||
    !isRecord(options.receive) ||
    !isIntegerInRange(options.receive.maxMessages, 1, MAX_DEAD_LETTER_BATCH_SIZE) ||
    !isIntegerInRange(options.receive.waitSeconds, 0, 20) ||
    !isIntegerInRange(options.receive.visibilitySeconds, 0, 43200)
  ) {
    throw new Error('Invalid dead-letter alert handoff configuration');
  }

  if (signal?.aborted) {
    return Object.freeze({ status: 'read_failed', reason: 'aborted' });
  }

  const receiveOptions: DeadLetterReceiveOptions = {
    maxMessages: options.receive.maxMessages,
    waitSeconds: options.receive.waitSeconds,
    visibilitySeconds: options.receive.visibilitySeconds,
  };

  let received: unknown;
  try {
    received = await options.reader.receive(receiveOptions, signal);
  } catch {
    return Object.freeze({
      status: 'read_failed',
      reason: signal?.aborted ? 'aborted' : 'reader_error',
    });
  }

  if (signal?.aborted) {
    return Object.freeze({ status: 'read_failed', reason: 'aborted' });
  }

  const observation = summarizeBatch(received, receiveOptions.maxMessages);
  if (!observation) {
    return Object.freeze({ status: 'read_failed', reason: 'invalid_response' });
  }

  if (observation.observedCount === 0) {
    return Object.freeze({ status: 'empty', observation });
  }

  try {
    await options.notify(observation, signal);
  } catch {
    return Object.freeze({
      status: 'notify_failed',
      reason: signal?.aborted ? 'aborted' : 'notifier_error',
      observation,
    });
  }

  return Object.freeze({ status: 'alerted', observation });
}
