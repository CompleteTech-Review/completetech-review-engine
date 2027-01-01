import { z } from 'zod';

const MAX_CHANGES = 100;
const MAX_FILE_PATH_LENGTH = 1024;
const MAX_NAME_LENGTH = 253;

const headShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

const nonemptyString = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0);

const changeSchema = z.strictObject({
  file: nonemptyString(MAX_FILE_PATH_LENGTH),
  line: z.number().int().positive().safe().optional(),
  manifest: z.unknown(),
});

const inputSchema = z.strictObject({
  headSha: headShaSchema,
  before: z.array(changeSchema).max(MAX_CHANGES),
  after: z.array(changeSchema).max(MAX_CHANGES),
});

const DIRECTIONS = ['scaleUp', 'scaleDown'] as const;

export type ScalingDirection = (typeof DIRECTIONS)[number];
export type ExplicitSelectPolicy = 'Max' | 'Min' | 'Disabled';
export type ComparisonSide = 'before' | 'after';

export interface HpaSourceLocation {
  file: string;
  line?: number;
}

export interface HpaIdentity {
  namespace: string;
  name: string;
}

export interface HpaTargetRef {
  apiVersion: string;
  kind: string;
  name: string;
}

export type HpaDirectionDisabledCode =
  | 'direction-disabled'
  | 'target-changed'
  | 'behavior-unknown'
  | 'duplicate-identity'
  | 'invalid-identity';

export interface HpaDirectionDisabledObservation {
  code: HpaDirectionDisabledCode;
  headSha: string;
  evidenceLevel: 'model_inferred';
  hpa?: HpaIdentity;
  target?: HpaTargetRef;
  beforeTarget?: HpaTargetRef;
  afterTarget?: HpaTargetRef;
  direction?: ScalingDirection;
  beforeSelectPolicy?: ExplicitSelectPolicy;
  afterSelectPolicy?: ExplicitSelectPolicy;
  side?: ComparisonSide;
  beforeLocation?: HpaSourceLocation;
  afterLocation?: HpaSourceLocation;
  beforeLocations?: HpaSourceLocation[];
  afterLocations?: HpaSourceLocation[];
  explanation: string;
  recommendation: string;
}

export interface HpaDirectionDisabledResult {
  headSha: string;
  evidenceLevel: 'model_inferred';
  observations: HpaDirectionDisabledObservation[];
}

interface ParsedHpaEntry {
  hpa: HpaIdentity;
  target: HpaTargetRef;
  location: HpaSourceLocation;
  directions: Record<ScalingDirection, DirectionPolicyState>;
}

type DirectionPolicyState =
  | { kind: 'enabled'; selectPolicy: 'Max' | 'Min' }
  | { kind: 'disabled'; selectPolicy: 'Disabled' }
  | { kind: 'missing' }
  | { kind: 'invalid' };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_NAME_LENGTH && value.trim().length > 0;

const hpaKey = (hpa: HpaIdentity): string => JSON.stringify([hpa.namespace, hpa.name]);

const targetsEqual = (a: HpaTargetRef, b: HpaTargetRef): boolean =>
  a.apiVersion === b.apiVersion && a.kind === b.kind && a.name === b.name;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (a: HpaSourceLocation, b: HpaSourceLocation): number =>
  compareText(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0);

const toLocation = (file: string, line?: number): HpaSourceLocation => ({
  file,
  ...(line === undefined ? {} : { line }),
});

const readDirectionState = (
  manifest: Record<string, unknown>,
  direction: ScalingDirection,
): DirectionPolicyState => {
  if (!isPlainObject(manifest.spec)) return { kind: 'missing' };
  const { behavior } = manifest.spec;
  if (behavior === undefined || behavior === null) return { kind: 'missing' };
  if (!isPlainObject(behavior)) return { kind: 'invalid' };

  const rules = behavior[direction];
  if (rules === undefined || rules === null) return { kind: 'missing' };
  if (!isPlainObject(rules)) return { kind: 'invalid' };

  const { selectPolicy } = rules;
  if (selectPolicy === undefined || selectPolicy === null) return { kind: 'missing' };
  if (selectPolicy === 'Disabled') return { kind: 'disabled', selectPolicy: 'Disabled' };
  if (selectPolicy === 'Max' || selectPolicy === 'Min') {
    return { kind: 'enabled', selectPolicy };
  }
  return { kind: 'invalid' };
};

const advice: Record<HpaDirectionDisabledCode, { explanation: string; recommendation: string }> = {
  'direction-disabled': {
    explanation:
      'An explicitly enabled scaling direction changed to Disabled on the same retained HPA and scale target.',
    recommendation:
      'Confirm that disabling scaling in this direction is intentional and document the operational rationale.',
  },
  'target-changed': {
    explanation:
      'The retained HPA scaleTargetRef changed between the before and after manifests, so scaling direction changes are not attributed to the same target.',
    recommendation:
      'Review scaling behavior for the old and new targets separately before comparing disabled directions.',
  },
  'behavior-unknown': {
    explanation:
      'Explicit behavior or selectPolicy information is missing or invalid on at least one side; no cluster default is assumed.',
    recommendation:
      'Declare explicit selectPolicy values on both sides before treating a scaling direction transition as confirmed.',
  },
  'duplicate-identity': {
    explanation:
      'Multiple HPA manifests share the same namespace and name on at least one side, so no single declaration is selected.',
    recommendation:
      'Deduplicate or reconcile the HPA manifests for this namespace and name before re-running the comparison.',
  },
  'invalid-identity': {
    explanation:
      'An autoscaling/v2 HPA manifest omits or has an invalid metadata.namespace, metadata.name, or spec.scaleTargetRef.',
    recommendation:
      'Provide valid nonempty namespace, name, and scaleTargetRef fields (each at most 253 characters).',
  },
};

const extractEntries = (
  changes: Array<z.infer<typeof changeSchema>>,
  side: ComparisonSide,
  headSha: string,
  invalidObservations: HpaDirectionDisabledObservation[],
): Map<string, ParsedHpaEntry[]> => {
  const byKey = new Map<string, ParsedHpaEntry[]>();

  for (const change of changes) {
    if (!isPlainObject(change.manifest)) continue;
    const { manifest } = change;
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler') {
      continue;
    }

    const location = toLocation(change.file, change.line);
    const metadata = isPlainObject(manifest.metadata) ? manifest.metadata : undefined;
    const spec = isPlainObject(manifest.spec) ? manifest.spec : undefined;
    const scaleTargetRef =
      spec && isPlainObject(spec.scaleTargetRef) ? spec.scaleTargetRef : undefined;

    if (
      !metadata ||
      !isValidIdentifier(metadata.namespace) ||
      !isValidIdentifier(metadata.name) ||
      !scaleTargetRef ||
      !isValidIdentifier(scaleTargetRef.apiVersion) ||
      !isValidIdentifier(scaleTargetRef.kind) ||
      !isValidIdentifier(scaleTargetRef.name)
    ) {
      invalidObservations.push({
        code: 'invalid-identity',
        headSha,
        evidenceLevel: 'model_inferred',
        side,
        ...(side === 'before' ? { beforeLocation: location } : { afterLocation: location }),
        ...advice['invalid-identity'],
      });
      continue;
    }

    const entry: ParsedHpaEntry = {
      hpa: { namespace: metadata.namespace, name: metadata.name },
      target: {
        apiVersion: scaleTargetRef.apiVersion,
        kind: scaleTargetRef.kind,
        name: scaleTargetRef.name,
      },
      location,
      directions: {
        scaleUp: readDirectionState(manifest, 'scaleUp'),
        scaleDown: readDirectionState(manifest, 'scaleDown'),
      },
    };

    const key = hpaKey(entry.hpa);
    const existing = byKey.get(key);
    if (existing) {
      existing.push(entry);
    } else {
      byKey.set(key, [entry]);
    }
  }

  return byKey;
};

const policyField = (state: DirectionPolicyState): ExplicitSelectPolicy | undefined => {
  if (state.kind === 'enabled' || state.kind === 'disabled') return state.selectPolicy;
  return undefined;
};

const compareObservations = (
  a: HpaDirectionDisabledObservation,
  b: HpaDirectionDisabledObservation,
): number =>
  compareText(a.code, b.code) ||
  compareText(a.hpa?.namespace ?? '', b.hpa?.namespace ?? '') ||
  compareText(a.hpa?.name ?? '', b.hpa?.name ?? '') ||
  compareText(a.direction ?? '', b.direction ?? '') ||
  compareText(a.side ?? '', b.side ?? '') ||
  compareText(a.beforeLocation?.file ?? '', b.beforeLocation?.file ?? '') ||
  (a.beforeLocation?.line ?? 0) - (b.beforeLocation?.line ?? 0) ||
  compareText(a.afterLocation?.file ?? '', b.afterLocation?.file ?? '') ||
  (a.afterLocation?.line ?? 0) - (b.afterLocation?.line ?? 0);

/**
 * Compare paired parsed autoscaling/v2 HPA manifests to report retained HPAs
 * where an explicitly enabled scaling direction becomes Disabled.
 * Pure, deterministic, offline and internal to @ctr/review. Does not assume
 * cluster defaults, parse YAML, contact Kubernetes or predict traffic capacity.
 */
export function compareHpaDirectionDisabled(input: unknown): HpaDirectionDisabledResult {
  const { headSha, before, after } = inputSchema.parse(input);
  const observations: HpaDirectionDisabledObservation[] = [];

  const beforeByKey = extractEntries(before, 'before', headSha, observations);
  const afterByKey = extractEntries(after, 'after', headSha, observations);

  const retainedKeys = [...beforeByKey.keys()].filter((key) => afterByKey.has(key));

  for (const key of retainedKeys) {
    const beforeEntries = beforeByKey.get(key) ?? [];
    const afterEntries = afterByKey.get(key) ?? [];

    if (beforeEntries.length > 1 || afterEntries.length > 1) {
      const sample = beforeEntries[0] ?? afterEntries[0];
      if (!sample) continue;
      observations.push({
        code: 'duplicate-identity',
        headSha,
        evidenceLevel: 'model_inferred',
        hpa: sample.hpa,
        beforeLocations: beforeEntries.map((e) => e.location).sort(compareLocations),
        afterLocations: afterEntries.map((e) => e.location).sort(compareLocations),
        ...advice['duplicate-identity'],
      });
      continue;
    }

    const prev = beforeEntries[0];
    const next = afterEntries[0];
    if (!prev || !next) continue;

    if (!targetsEqual(prev.target, next.target)) {
      observations.push({
        code: 'target-changed',
        headSha,
        evidenceLevel: 'model_inferred',
        hpa: prev.hpa,
        beforeTarget: prev.target,
        afterTarget: next.target,
        beforeLocation: prev.location,
        afterLocation: next.location,
        ...advice['target-changed'],
      });
      continue;
    }

    for (const direction of DIRECTIONS) {
      const prevState = prev.directions[direction];
      const nextState = next.directions[direction];

      if (prevState.kind === 'enabled' && nextState.kind === 'disabled') {
        observations.push({
          code: 'direction-disabled',
          headSha,
          evidenceLevel: 'model_inferred',
          hpa: prev.hpa,
          target: prev.target,
          direction,
          beforeSelectPolicy: prevState.selectPolicy,
          afterSelectPolicy: nextState.selectPolicy,
          beforeLocation: prev.location,
          afterLocation: next.location,
          ...advice['direction-disabled'],
        });
        continue;
      }

      const involvesUnknown =
        prevState.kind === 'invalid' ||
        nextState.kind === 'invalid' ||
        (prevState.kind === 'missing' && nextState.kind === 'disabled') ||
        (prevState.kind === 'enabled' && nextState.kind === 'missing') ||
        (prevState.kind === 'disabled' && nextState.kind === 'missing');

      if (involvesUnknown) {
        const beforeSelectPolicy = policyField(prevState);
        const afterSelectPolicy = policyField(nextState);
        observations.push({
          code: 'behavior-unknown',
          headSha,
          evidenceLevel: 'model_inferred',
          hpa: prev.hpa,
          target: prev.target,
          direction,
          ...(beforeSelectPolicy === undefined ? {} : { beforeSelectPolicy }),
          ...(afterSelectPolicy === undefined ? {} : { afterSelectPolicy }),
          beforeLocation: prev.location,
          afterLocation: next.location,
          ...advice['behavior-unknown'],
        });
      }
    }
  }

  observations.sort(compareObservations);

  return {
    headSha,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
