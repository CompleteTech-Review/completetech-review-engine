import { z } from 'zod';

const MAX_CHANGES = 100;
const MAX_FILE_PATH_LENGTH = 1024;
const MAX_WINDOW_SECONDS = 3600;
const DIRECTIONS = ['scaleUp', 'scaleDown'] as const;
type Direction = (typeof DIRECTIONS)[number];

const revisionSchema = z
  .array(
    z.strictObject({
      file: z
        .string()
        .max(MAX_FILE_PATH_LENGTH)
        .refine((file) => file.trim().length > 0),
      line: z.number().int().positive().safe().optional(),
      manifest: z.unknown(),
    }),
  )
  .max(MAX_CHANGES);
const inputSchema = z.strictObject({
  baseHeadSha: z.string().regex(/^[a-f0-9]{40}$/),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  base: revisionSchema,
  head: revisionSchema,
});

type Change = z.infer<typeof revisionSchema>[number];
type Reason =
  'duplicate-identity' | 'target-replaced' | 'identity-incomplete' | 'window-indeterminate';
type Code =
  'reduced-scale-down-stabilization' | 'increased-scale-up-delay' | 'comparison-indeterminate';

export interface HpaStabilizationDriftObservation {
  code: Code;
  namespace?: string;
  name?: string;
  direction?: Direction;
  oldSeconds?: number;
  newSeconds?: number;
  reason?: Reason;
  file: string;
  line?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  explanation: string;
}

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const isWindow = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_WINDOW_SECONDS;
const identityKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const targetKey = (target: Record<string, unknown>) =>
  JSON.stringify([target.apiVersion, target.kind, target.name]);

interface Entry {
  change: Change;
  namespace: string;
  name: string;
  target: Record<string, unknown>;
  spec: Record<string, unknown>;
}

function collect(changes: Change[]): { entries: Map<string, Entry[]>; incomplete: Change[] } {
  const entries = new Map<string, Entry[]>();
  const incomplete: Change[] = [];
  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const metadata = object(manifest.metadata);
    const namespace = metadata.namespace;
    const name = metadata.name;
    if (!nonempty(namespace) || !nonempty(name)) {
      incomplete.push(change);
      continue;
    }
    const spec = object(manifest.spec);
    const entry: Entry = {
      change,
      namespace,
      name,
      target: object(spec.scaleTargetRef),
      spec,
    };
    const key = identityKey(namespace, name);
    const group = entries.get(key) ?? [];
    group.push(entry);
    entries.set(key, group);
  }
  return { entries, incomplete };
}

/** Compare explicit stabilization windows on retained parsed HPAs; deterministic, bounded and offline. */
export function compareHpaStabilizationDrift(input: unknown): {
  observations: HpaStabilizationDriftObservation[];
} {
  const parsed = inputSchema.parse(input);
  const before = collect(parsed.base);
  const after = collect(parsed.head);
  const observations: HpaStabilizationDriftObservation[] = [];
  const add = (
    code: Code,
    entry: Entry,
    extra: Partial<
      Pick<HpaStabilizationDriftObservation, 'direction' | 'oldSeconds' | 'newSeconds' | 'reason'>
    > = {},
  ) => {
    observations.push({
      code,
      namespace: entry.namespace,
      name: entry.name,
      ...extra,
      file: entry.change.file,
      ...(entry.change.line === undefined ? {} : { line: entry.change.line }),
      headSha: parsed.headSha,
      evidenceLevel: 'model_inferred',
      explanation:
        code === 'comparison-indeterminate'
          ? 'The explicit stabilization windows cannot be compared from the supplied manifests.'
          : 'An explicit HPA stabilization window changed between the supplied revisions.',
    });
  };

  for (const [key, currentGroup] of after.entries) {
    const previousGroup = before.entries.get(key);
    if (!previousGroup) continue;
    const current = currentGroup[0]!;
    const previous = previousGroup[0]!;
    if (currentGroup.length > 1 || previousGroup.length > 1) {
      add('comparison-indeterminate', current, { reason: 'duplicate-identity' });
      continue;
    }
    const hasPreviousTarget =
      nonempty(previous.target.apiVersion) &&
      nonempty(previous.target.kind) &&
      nonempty(previous.target.name);
    const hasCurrentTarget =
      nonempty(current.target.apiVersion) &&
      nonempty(current.target.kind) &&
      nonempty(current.target.name);
    if (!hasPreviousTarget || !hasCurrentTarget) {
      add('comparison-indeterminate', current, { reason: 'identity-incomplete' });
      continue;
    }
    if (targetKey(previous.target) !== targetKey(current.target)) {
      add('comparison-indeterminate', current, { reason: 'target-replaced' });
      continue;
    }

    for (const direction of DIRECTIONS) {
      const oldRules = object(object(previous.spec.behavior)[direction]);
      const newRules = object(object(current.spec.behavior)[direction]);
      if (oldRules.selectPolicy === 'Disabled' || newRules.selectPolicy === 'Disabled') {
        if (
          oldRules.selectPolicy !== newRules.selectPolicy ||
          oldRules.stabilizationWindowSeconds !== newRules.stabilizationWindowSeconds
        )
          add('comparison-indeterminate', current, { direction, reason: 'window-indeterminate' });
        continue;
      }
      const oldValue = oldRules.stabilizationWindowSeconds;
      const newValue = newRules.stabilizationWindowSeconds;
      const oldMissing = oldValue === undefined || oldValue === null;
      const newMissing = newValue === undefined || newValue === null;
      if (oldMissing && newMissing) continue;
      if (!isWindow(oldValue) || !isWindow(newValue)) {
        add('comparison-indeterminate', current, { direction, reason: 'window-indeterminate' });
        continue;
      }
      if (direction === 'scaleDown' && newValue < oldValue)
        add('reduced-scale-down-stabilization', current, {
          direction,
          oldSeconds: oldValue,
          newSeconds: newValue,
        });
      if (direction === 'scaleUp' && newValue > oldValue)
        add('increased-scale-up-delay', current, {
          direction,
          oldSeconds: oldValue,
          newSeconds: newValue,
        });
    }
  }

  for (const change of after.incomplete) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const entry: Entry = {
      change,
      namespace: nonempty(object(manifest.metadata).namespace)
        ? (object(manifest.metadata).namespace as string)
        : '(missing namespace)',
      name: nonempty(object(manifest.metadata).name)
        ? (object(manifest.metadata).name as string)
        : '(unnamed HPA)',
      target: {},
      spec: {},
    };
    add('comparison-indeterminate', entry, { reason: 'identity-incomplete' });
  }
  return { observations };
}
