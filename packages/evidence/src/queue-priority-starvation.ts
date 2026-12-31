/** Offline comparison of normalized strict-priority queue capacity and declared arrivals. */
export const QUEUE_PRIORITY_STARVATION_VERSION = '1.0.0';

const MAX_QUEUES = 100;
const MAX_CLASSES = 100;
const MAX_PRODUCERS = 100;
const MAX_TEXT = 1024;

export interface QueuePriorityProducer {
  readonly id: string;
  readonly sustainedArrivalBound?: number;
  readonly unit?: string;
  readonly file: string;
  readonly line?: number;
}

export interface QueuePriorityClass {
  readonly name: string;
  /** Lower numbers have higher strict priority. */
  readonly priority: number;
  readonly producers: readonly QueuePriorityProducer[];
}

export interface QueuePriorityConfiguration {
  readonly id: string;
  readonly scheduling: 'strict-priority' | 'fair' | (string & {});
  readonly serviceCapacity: number;
  readonly unit: string;
  readonly classes: readonly QueuePriorityClass[];
}

export interface CompareQueuePriorityStarvationInput {
  readonly base: readonly QueuePriorityConfiguration[];
  readonly head: readonly QueuePriorityConfiguration[];
}

export interface QueuePrioritySourceLocation {
  readonly file: string;
  readonly line?: number;
}

export interface QueuePriorityContribution extends QueuePrioritySourceLocation {
  readonly className: string;
  readonly declaredDemand: number;
}

export interface QueuePriorityStarvationFinding {
  readonly queueId: string;
  readonly className: string;
  readonly declaredDemand: number;
  readonly availableCapacity: number;
  readonly unmetDemand: number;
  readonly contributingClasses: readonly QueuePriorityContribution[];
  readonly sourceLocations: readonly QueuePrioritySourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT;
const validRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isSafeInteger(value);

function validate(input: unknown): asserts input is CompareQueuePriorityStarvationInput {
  const root = record(input);
  if (
    !root ||
    !Array.isArray(root.base) ||
    !Array.isArray(root.head) ||
    root.base.length > MAX_QUEUES ||
    root.head.length > MAX_QUEUES
  ) {
    throw new Error('invalid queue priority starvation input');
  }
  for (const configurations of [root.base, root.head]) {
    const ids = new Set<string>();
    for (const value of configurations) {
      const queue = record(value);
      if (
        !queue ||
        !validText(queue.id) ||
        ids.has(queue.id) ||
        !validText(queue.unit) ||
        !validRate(queue.serviceCapacity) ||
        !Array.isArray(queue.classes) ||
        queue.classes.length > MAX_CLASSES
      ) {
        throw new Error('invalid queue priority starvation input');
      }
      ids.add(queue.id);
      const names = new Set<string>();
      const priorities = new Set<number>();
      let producerCount = 0;
      for (const classValue of queue.classes) {
        const item = record(classValue);
        if (
          !item ||
          !validText(item.name) ||
          names.has(item.name) ||
          !Number.isSafeInteger(item.priority) ||
          (item.priority as number) < 0 ||
          priorities.has(item.priority as number) ||
          !Array.isArray(item.producers)
        ) {
          throw new Error('invalid queue priority starvation input');
        }
        names.add(item.name);
        priorities.add(item.priority as number);
        producerCount += item.producers.length;
        if (producerCount > MAX_PRODUCERS)
          throw new Error('invalid queue priority starvation input');
        const producerIds = new Set<string>();
        for (const producerValue of item.producers) {
          const producer = record(producerValue);
          if (
            !producer ||
            !validText(producer.id) ||
            producerIds.has(producer.id) ||
            !validText(producer.file) ||
            (producer.line !== undefined &&
              (!Number.isSafeInteger(producer.line) || (producer.line as number) < 1)) ||
            (producer.sustainedArrivalBound !== undefined &&
              !validRate(producer.sustainedArrivalBound)) ||
            (producer.unit !== undefined && !validText(producer.unit))
          ) {
            throw new Error('invalid queue priority starvation input');
          }
          producerIds.add(producer.id);
        }
      }
    }
  }
}

interface Evaluation {
  readonly demand: number;
  readonly unmet: number;
  readonly available: number;
  readonly contributors: readonly QueuePriorityContribution[];
  readonly sources: readonly QueuePrioritySourceLocation[];
}

function evaluate(queue: QueuePriorityConfiguration): Map<string, Evaluation> | null {
  if (queue.scheduling !== 'strict-priority') return null;
  let remaining = queue.serviceCapacity;
  const result = new Map<string, Evaluation>();
  const sorted = [...queue.classes].sort((a, b) => a.priority - b.priority || cmp(a.name, b.name));
  for (const item of sorted) {
    if (
      item.producers.some(
        (producer) =>
          producer.sustainedArrivalBound === undefined ||
          (producer.unit ?? queue.unit) !== queue.unit,
      )
    )
      return null;
    const demand = item.producers.reduce(
      (sum, producer) => sum + producer.sustainedArrivalBound!,
      0,
    );
    if (!Number.isSafeInteger(demand)) return null;
    const available = remaining;
    const served = Math.min(demand, available);
    const unmet = demand - served;
    const sources = [...item.producers]
      .sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || cmp(a.id, b.id))
      .map(({ file, line }) => ({ file, ...(line === undefined ? {} : { line }) }));
    const contributors = sorted.slice(0, sorted.indexOf(item)).flatMap((higher) => {
      const higherDemand = higher.producers.reduce(
        (sum, producer) => sum + (producer.sustainedArrivalBound ?? 0),
        0,
      );
      if (higherDemand === 0) return [];
      return [...higher.producers]
        .sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || cmp(a.id, b.id))
        .map((source) => ({
          className: higher.name,
          declaredDemand: higherDemand,
          file: source.file,
          ...(source.line === undefined ? {} : { line: source.line }),
        }));
    });
    result.set(item.name, { demand, unmet, available, contributors, sources });
    remaining = Math.max(0, remaining - demand);
  }
  return result;
}

/** Compare normalized queue inputs; no broker defaults, workload assumptions, or runtime access are used. */
export function compareQueuePriorityStarvation(input: CompareQueuePriorityStarvationInput): {
  readonly validatorVersion: typeof QUEUE_PRIORITY_STARVATION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly QueuePriorityStarvationFinding[];
  readonly inconclusiveQueueIds: readonly string[];
} {
  validate(input);
  const baseById = new Map(input.base.map((queue) => [queue.id, queue]));
  const findings: QueuePriorityStarvationFinding[] = [];
  const inconclusive = new Set<string>();
  for (const head of [...input.head].sort((a, b) => cmp(a.id, b.id))) {
    const previousQueue = baseById.get(head.id);
    if (previousQueue && previousQueue.unit !== head.unit) {
      inconclusive.add(head.id);
      continue;
    }
    const current = evaluate(head);
    const previous = previousQueue ? evaluate(previousQueue) : new Map<string, Evaluation>();
    if (!current || !previous) {
      inconclusive.add(head.id);
      continue;
    }
    for (const [className, value] of current) {
      const priorUnmet = previous.get(className)?.unmet ?? 0;
      if (value.unmet <= priorUnmet || value.unmet === 0) continue;
      findings.push({
        queueId: head.id,
        className,
        declaredDemand: value.demand,
        availableCapacity: value.available,
        unmetDemand: value.unmet - priorUnmet,
        contributingClasses: value.contributors,
        sourceLocations: value.sources,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => cmp(a.queueId, b.queueId) || cmp(a.className, b.className));
  return {
    validatorVersion: QUEUE_PRIORITY_STARVATION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusiveQueueIds: [...inconclusive].sort(cmp),
  };
}
