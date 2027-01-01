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
  value: z.number().int().nonnegative().safe(),
  unit: z.enum(['ms', 's', 'm', 'h', 'd', 'w']),
});
const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  settings: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        retention: z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('explicit'), duration: durationSchema }),
          z.strictObject({ kind: z.literal('absent') }),
          z.strictObject({ kind: z.literal('conflicting') }),
          z.strictObject({ kind: z.literal('inherited') }),
          z.strictObject({ kind: z.literal('unknown') }),
        ]),
      }),
    )
    .max(1000),
  minimums: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        purpose: z.enum(['processing', 'recovery']),
        duration: durationSchema,
      }),
    )
    .max(1000),
});

const multipliers = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
} as const;
const toMilliseconds = (duration: { value: number; unit: keyof typeof multipliers }) => {
  const result = duration.value * multipliers[duration.unit];
  if (!Number.isSafeInteger(result)) throw new Error('Queue retention duration is out of range');
  return result;
};
type Code = 'retention-below-minimum' | 'observation-unresolved';
const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'retention-below-minimum': {
    explanation:
      'The explicit queue message retention is shorter than the caller-supplied minimum window.',
    recommendation:
      'Review the declared retention against the required processing or recovery window.',
  },
  'observation-unresolved': {
    explanation:
      'Queue retention or its caller-supplied minimum is absent, conflicting, inherited, or unknown.',
    recommendation:
      'Supply an explicit, unambiguous retention and minimum for this queue and revision.',
  },
};
const queueKey = (queue: { scope: string; name: string }) =>
  JSON.stringify([queue.scope, queue.name]);

/** Compare explicit queue message retention with caller-supplied windows offline. */
export function reviewQueueRetention(input: unknown) {
  const { headSha, settings, minimums } = inputSchema.parse(input);
  const revisions = new Set([...settings, ...minimums].map((item) => item.revision));
  if (revisions.size > 1) throw new Error('Queue retention review contains mixed revisions');
  const assertUnique = (
    items: Array<{ queue: { scope: string; name: string } }>,
    label: string,
  ) => {
    const seen = new Set<string>();
    for (const item of items) {
      const key = queueKey(item.queue);
      if (seen.has(key)) throw new Error(`Duplicate ${label} queue identity`);
      seen.add(key);
    }
  };
  assertUnique(settings, 'setting');
  assertUnique(minimums, 'minimum');
  const settingsByQueue = new Map(settings.map((item) => [queueKey(item.queue), item]));
  const minimumsByQueue = new Map(minimums.map((item) => [queueKey(item.queue), item]));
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

  for (const minimum of minimums) {
    const setting = settingsByQueue.get(queueKey(minimum.queue));
    if (!setting || setting.retention.kind !== 'explicit') {
      add(
        'observation-unresolved',
        minimum.queue,
        minimum.revision,
        setting?.location ?? minimum.location,
      );
      continue;
    }
    const retentionMs = toMilliseconds(setting.retention.duration);
    const minimumMs = toMilliseconds(minimum.duration);
    if (retentionMs < minimumMs)
      add('retention-below-minimum', setting.queue, setting.revision, setting.location);
  }
  for (const setting of settings) {
    if (!minimumsByQueue.has(queueKey(setting.queue)))
      add('observation-unresolved', setting.queue, setting.revision, setting.location);
  }
  return { observations };
}
