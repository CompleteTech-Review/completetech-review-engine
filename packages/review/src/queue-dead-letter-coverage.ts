import { z } from 'zod';

const identitySchema = z.strictObject({
  scope: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(512),
});
const locationSchema = z.strictObject({
  file: z.string().trim().min(1).max(1024),
  line: z.number().int().positive().safe().optional(),
});
const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  settings: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        deadLetter: z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('none') }),
          z.strictObject({ kind: z.literal('configured'), destination: identitySchema }),
        ]),
        deliveryLimit: z.number().int().positive().safe().optional(),
      }),
    )
    .max(1000),
  requirements: z
    .array(
      z.strictObject({
        queue: identitySchema,
        revision: z.string().trim().min(1).max(256),
        location: locationSchema,
        routeRequired: z.boolean(),
        maximumDeliveryLimit: z.number().int().positive().safe().optional(),
      }),
    )
    .max(1000),
  inventory: z.strictObject({ complete: z.boolean(), queues: z.array(identitySchema).max(1000) }),
});

type Code =
  | 'missing-required-route'
  | 'route-to-self'
  | 'unresolved-destination'
  | 'delivery-limit-exceeded'
  | 'dead-letter-cycle';
const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'missing-required-route': {
    explanation:
      'A caller-required dead-letter route is not configured or its queue setting is missing.',
    recommendation: 'Provide a normalized dead-letter destination for this queue.',
  },
  'route-to-self': {
    explanation: 'The configured dead-letter destination is the same queue as its source.',
    recommendation: 'Route dead-letter messages to a distinct queue.',
  },
  'unresolved-destination': {
    explanation:
      'The configured dead-letter destination is absent from the complete supplied queue inventory.',
    recommendation:
      'Add the destination to the inventory or correct the configured destination identity.',
  },
  'delivery-limit-exceeded': {
    explanation: 'The configured delivery limit is above the caller-supplied maximum.',
    recommendation: 'Set the delivery limit to the supplied maximum or below.',
  },
  'dead-letter-cycle': {
    explanation: 'The configured dead-letter routes form a cycle.',
    recommendation:
      'Change a route so dead-letter routing terminates at a distinct queue without a return path.',
  },
};
const queueKey = (queue: { scope: string; name: string }) =>
  JSON.stringify([queue.scope, queue.name]);

/** Compare normalized dead-letter settings with explicit caller requirements offline. */
export function reviewQueueDeadLetterCoverage(input: unknown) {
  const { headSha, settings, requirements, inventory } = inputSchema.parse(input);
  const revisions = new Set([...settings, ...requirements].map((item) => item.revision));
  if (revisions.size > 1) throw new Error('Queue dead-letter review contains mixed revisions');
  const assertUnique = (
    items: Array<{ queue: { scope: string; name: string } }>,
    label: string,
  ) => {
    const seen = new Set<string>();
    for (const item of items) {
      const key = queueKey(item.queue);
      if (seen.has(key)) throw new Error(`Conflicting ${label} observations for queue identity`);
      seen.add(key);
    }
  };
  assertUnique(settings, 'setting');
  assertUnique(requirements, 'requirement');
  const settingsByQueue = new Map(settings.map((item) => [queueKey(item.queue), item]));
  const inventoryKeys = new Set(inventory.queues.map(queueKey));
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

  for (const requirement of requirements) {
    const setting = settingsByQueue.get(queueKey(requirement.queue));
    const source = setting ?? requirement;
    if (requirement.routeRequired && (!setting || setting.deadLetter.kind === 'none')) {
      add('missing-required-route', requirement.queue, requirement.revision, source.location);
    }
    if (
      setting?.deliveryLimit !== undefined &&
      requirement.maximumDeliveryLimit !== undefined &&
      setting.deliveryLimit > requirement.maximumDeliveryLimit
    ) {
      add('delivery-limit-exceeded', setting.queue, setting.revision, setting.location);
    }
  }
  for (const setting of settings) {
    if (setting.deadLetter.kind !== 'configured') continue;
    const destination = setting.deadLetter.destination;
    const sourceKey = queueKey(setting.queue);
    const destinationKey = queueKey(destination);
    if (sourceKey === destinationKey)
      add('route-to-self', setting.queue, setting.revision, setting.location);
    else if (inventory.complete && !inventoryKeys.has(destinationKey))
      add('unresolved-destination', setting.queue, setting.revision, setting.location);
  }

  // Each walk is bounded by the number of normalized settings, so even malformed cyclic input terminates.
  const reportedCycles = new Set<string>();
  const finished = new Set<string>();
  for (const start of settings) {
    const path: string[] = [];
    const positions = new Map<string, number>();
    let current = queueKey(start.queue);
    while (
      !finished.has(current) &&
      settingsByQueue.has(current) &&
      path.length <= settings.length
    ) {
      const prior = positions.get(current);
      if (prior !== undefined) {
        const cycle = path.slice(prior);
        const signature = [...cycle].sort().join('|');
        if (!reportedCycles.has(signature)) {
          reportedCycles.add(signature);
          const member = settingsByQueue.get(cycle[0]!);
          if (member) add('dead-letter-cycle', member.queue, member.revision, member.location);
        }
        break;
      }
      positions.set(current, path.length);
      path.push(current);
      const setting = settingsByQueue.get(current);
      current =
        setting?.deadLetter.kind === 'configured' &&
        queueKey(setting.deadLetter.destination) !== queueKey(setting.queue)
          ? queueKey(setting.deadLetter.destination)
          : '';
      if (!current) break;
    }
    for (const key of path) finished.add(key);
  }
  return { observations };
}
