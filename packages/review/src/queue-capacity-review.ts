import { z } from 'zod';

const identitySchema = z.strictObject({
  scope: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(512),
});
const locationSchema = z.strictObject({
  file: z.string().trim().min(1).max(1024),
  line: z.number().int().positive().safe().optional(),
});
const positiveCapacity = z.number().finite().positive();
const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  settings: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        capacity: z.discriminatedUnion('kind', [
          z.strictObject({
            kind: z.literal('finite'),
            value: z.number().finite().nonnegative(),
            unit: z.string().trim().min(1).max(64),
          }),
          z.strictObject({ kind: z.literal('unbounded') }),
          z.strictObject({ kind: z.literal('unknown') }),
        ]),
      }),
    )
    .max(1000),
  limits: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        maximum: z.strictObject({
          value: positiveCapacity,
          unit: z.string().trim().min(1).max(64),
        }),
      }),
    )
    .max(1000),
});

type Code = 'unbounded-capacity' | 'capacity-exceeded' | 'observation-missing';
const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'unbounded-capacity': {
    explanation: 'The declared queue capacity is unbounded while the supplied limit is finite.',
    recommendation: 'Set a finite queue capacity that respects the caller-supplied maximum.',
  },
  'capacity-exceeded': {
    explanation: 'The declared queue capacity exceeds the supplied finite maximum.',
    recommendation: 'Reduce the declared capacity to the supplied maximum or below.',
  },
  'observation-missing': {
    explanation:
      'A queue setting or its capacity observation is missing, so it cannot be compared with the supplied limit.',
    recommendation: 'Supply a normalized capacity observation for this queue and revision.',
  },
};

const queueKey = (queue: { scope: string; name: string }) =>
  JSON.stringify([queue.scope, queue.name]);

/** Compare caller-normalized queue settings and explicit limits offline for one reviewed head. */
export function reviewQueueCapacity(input: unknown) {
  const { headSha, settings, limits } = inputSchema.parse(input);
  const revisions = new Set([...settings, ...limits].map((item) => item.revision));
  if (revisions.size > 1) throw new Error('Queue capacity review contains mixed revisions');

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
  assertUnique(limits, 'limit');

  const settingsByQueue = new Map(settings.map((setting) => [queueKey(setting.queue), setting]));
  const limitsByQueue = new Map(limits.map((limit) => [queueKey(limit.queue), limit]));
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

  for (const limit of limits) {
    const setting = settingsByQueue.get(queueKey(limit.queue));
    if (!setting) {
      add('observation-missing', limit.queue, limit.revision, limit.location);
      continue;
    }
    if (setting.capacity.kind === 'unknown') {
      add('observation-missing', setting.queue, setting.revision, setting.location);
    } else if (setting.capacity.kind === 'unbounded') {
      add('unbounded-capacity', setting.queue, setting.revision, setting.location);
    } else {
      if (setting.capacity.unit !== limit.maximum.unit)
        throw new Error('Queue capacity setting and limit use inconsistent units');
      if (setting.capacity.value > limit.maximum.value)
        add('capacity-exceeded', setting.queue, setting.revision, setting.location);
    }
  }
  for (const setting of settings) {
    if (!limitsByQueue.has(queueKey(setting.queue)))
      add('observation-missing', setting.queue, setting.revision, setting.location);
  }
  return { observations };
}
