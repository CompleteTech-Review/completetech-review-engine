import { z } from 'zod';

const identitySchema = z.strictObject({
  scope: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(512),
});
const locationSchema = z.strictObject({
  file: z.string().trim().min(1).max(1024),
  line: z.number().int().positive().safe().optional(),
});
const durationSchema = z.strictObject({
  value: z.number().finite().positive(),
  unit: z.string().trim().min(1).max(64),
});
const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  settings: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        duration: durationSchema,
        renewal: z.enum(['enabled', 'disabled', 'unknown']),
      }),
    )
    .max(1000),
  consumers: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        maximumProcessing: durationSchema.optional(),
      }),
    )
    .max(1000),
});

type Code = 'visibility-window-short' | 'observation-unknown';
const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'visibility-window-short': {
    explanation:
      'The fixed visibility duration is shorter than a caller-supplied maximum processing time, and renewal is declared absent.',
    recommendation:
      'Review the declared visibility duration or processing bound, or explicitly configure a renewal mechanism.',
  },
  'observation-unknown': {
    explanation:
      'A visibility duration, maximum processing time, renewal declaration, or comparable unit is missing, conflicting, or unknown.',
    recommendation:
      'Supply one explicit, comparable declaration for this queue and revision, including its renewal status.',
  },
};

const key = (queue: { scope: string; name: string }, revision: string) =>
  JSON.stringify([queue.scope, queue.name, revision]);
const factors: Record<string, number> = {
  millisecond: 1,
  milliseconds: 1,
  ms: 1,
  second: 1_000,
  seconds: 1_000,
  s: 1_000,
  minute: 60_000,
  minutes: 60_000,
  min: 60_000,
  hour: 3_600_000,
  hours: 3_600_000,
  h: 3_600_000,
};

/** Compare caller-normalized visibility and processing declarations offline for one reviewed head. */
export function reviewQueueVisibility(input: unknown) {
  const { headSha, settings, consumers } = inputSchema.parse(input);
  const revisions = new Set([...settings, ...consumers].map((item) => item.revision));
  if (revisions.size > 1) throw new Error('Queue visibility review contains mixed revisions');

  const settingsByQueue = new Map<string, typeof settings>();
  for (const setting of settings) {
    const itemKey = key(setting.queue, setting.revision);
    settingsByQueue.set(itemKey, [...(settingsByQueue.get(itemKey) ?? []), setting]);
  }
  const consumersByQueue = new Map<string, number>();
  for (const consumer of consumers) {
    const itemKey = key(consumer.queue, consumer.revision);
    consumersByQueue.set(itemKey, (consumersByQueue.get(itemKey) ?? 0) + 1);
  }

  const observations: Array<{
    code: Code;
    queue: { scope: string; name: string };
    revision: string;
    file: string;
    line?: number;
    headSha: string;
    evidenceLevel: 'model_inferred';
    explanation: string;
    recommendation: string;
  }> = [];
  const add = (
    code: Code,
    queue: { scope: string; name: string },
    revision: string,
    location: { file: string; line?: number | undefined },
  ) =>
    observations.push({
      code,
      queue,
      revision,
      file: location.file,
      ...(location.line === undefined ? {} : { line: location.line }),
      headSha,
      evidenceLevel: 'model_inferred',
      ...advice[code],
    });

  for (const consumer of consumers) {
    if (!consumer.maximumProcessing) {
      add('observation-unknown', consumer.queue, consumer.revision, consumer.location);
      continue;
    }
    const matches = settingsByQueue.get(key(consumer.queue, consumer.revision)) ?? [];
    const setting = matches[0];
    if (matches.length !== 1 || !setting) {
      add('observation-unknown', consumer.queue, consumer.revision, consumer.location);
      continue;
    }
    const visibilityFactor = factors[setting.duration.unit.toLowerCase()];
    const processingFactor = factors[consumer.maximumProcessing.unit.toLowerCase()];
    if (
      visibilityFactor === undefined ||
      processingFactor === undefined ||
      setting.renewal === 'unknown'
    ) {
      add('observation-unknown', consumer.queue, consumer.revision, setting.location);
      continue;
    }
    if (
      setting.renewal === 'disabled' &&
      setting.duration.value * visibilityFactor <
        consumer.maximumProcessing.value * processingFactor
    ) {
      add('visibility-window-short', consumer.queue, consumer.revision, setting.location);
    }
  }
  for (const setting of settings) {
    if (!consumersByQueue.has(key(setting.queue, setting.revision)))
      add('observation-unknown', setting.queue, setting.revision, setting.location);
  }
  return { observations };
}
