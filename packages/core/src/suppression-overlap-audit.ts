import { z } from 'zod';
import { createLearnedSuppression, matchLearnedSuppression } from './learned-suppression.js';

const identifier = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value.trim().length > 0);
const scope = z
  .object({
    tenantId: identifier,
    repositoryId: identifier,
    agentId: identifier,
    fingerprint: identifier,
  })
  .strict();
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine((value) => !/\.\d{4}/.test(value), 'Timestamp precision exceeds milliseconds');

export interface SuppressionOverlapInterval {
  startsAt: string;
  endsAt: string;
  auditEventIds: string[];
}

function time(value: unknown, label: string): number {
  const parsed = Date.parse(timestamp.parse(value));
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${label}`);
  return parsed;
}

function canonicalRecord(record: ReturnType<typeof createLearnedSuppression>): string {
  return JSON.stringify({
    ...record,
    feedback: { ...record.feedback, occurredAt: Date.parse(record.feedback.occurredAt) },
    startsAt: Date.parse(record.startsAt),
    expiresAt: Date.parse(record.expiresAt),
    ...(record.revokedAt === undefined ? {} : { revokedAt: Date.parse(record.revokedAt) }),
  });
}

/** Explain exact-scope suppression coverage over a half-open range. This never applies a suppression. */
export function auditSuppressionOverlap(
  recordInputs: readonly unknown[],
  candidateInput: unknown,
  startsAtInput: unknown,
  endsAtInput: unknown,
): SuppressionOverlapInterval[] {
  const candidate = scope.parse(candidateInput);
  const rangeStart = time(startsAtInput, 'range start');
  const rangeEnd = time(endsAtInput, 'range end');
  if (rangeStart >= rangeEnd) throw new Error('Invalid requested range');

  const recordsByAuditId = new Map<string, ReturnType<typeof createLearnedSuppression>>();
  const signatures = new Map<string, string>();
  for (const recordInput of recordInputs) {
    const record = createLearnedSuppression(recordInput);
    const signature = canonicalRecord(record);
    const prior = signatures.get(record.auditEventId);
    if (prior !== undefined && prior !== signature)
      throw new Error(`Conflicting suppression rules reuse audit ID ${record.auditEventId}`);
    signatures.set(record.auditEventId, signature);
    recordsByAuditId.set(record.auditEventId, record);
  }

  const boundaries = new Set<number>([rangeStart, rangeEnd]);
  for (const record of recordsByAuditId.values()) {
    const start = Date.parse(record.startsAt);
    const end = Math.min(
      Date.parse(record.expiresAt),
      record.revokedAt === undefined ? Infinity : Date.parse(record.revokedAt),
    );
    if (start > rangeStart && start < rangeEnd) boundaries.add(start);
    if (end > rangeStart && end < rangeEnd) boundaries.add(end);
  }

  const ordered = [...boundaries].sort((a, b) => a - b);
  const intervals: SuppressionOverlapInterval[] = [];
  for (let index = 0; index < ordered.length - 1; index++) {
    const start = ordered[index]!;
    const end = ordered[index + 1]!;
    const point = new Date(start).toISOString();
    const auditEventIds = [...recordsByAuditId.values()]
      .filter((record) => matchLearnedSuppression(record, candidate, point) !== null)
      .map((record) => record.auditEventId)
      .sort();
    const previous = intervals.at(-1);
    if (
      previous !== undefined &&
      previous.endsAt === point &&
      previous.auditEventIds.length === auditEventIds.length &&
      previous.auditEventIds.every((id, position) => id === auditEventIds[position])
    ) {
      previous.endsAt = new Date(end).toISOString();
    } else {
      intervals.push({
        startsAt: point,
        endsAt: new Date(end).toISOString(),
        auditEventIds,
      });
    }
  }
  return intervals;
}
