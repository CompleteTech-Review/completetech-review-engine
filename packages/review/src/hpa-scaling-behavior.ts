import { z } from 'zod';

const MAX_CHANGES = 100;
const MAX_FILE_PATH_LENGTH = 1024;
const MAX_POLICIES_PER_DIRECTION = 100;
const MAX_INT32 = 2147483647;
const MAX_STABILIZATION_WINDOW_SECONDS = 3600;
const MAX_POLICY_PERIOD_SECONDS = 1800;

const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  changes: z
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
    .max(MAX_CHANGES),
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isInt32InRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const SELECT_POLICY_VALUES = new Set(['Max', 'Min', 'Disabled']);
const POLICY_TYPES = new Set(['Pods', 'Percent']);
const DIRECTIONS = ['scaleUp', 'scaleDown'] as const;

export type ScalingDirection = (typeof DIRECTIONS)[number];

export type HpaScalingBehaviorCode =
  | 'invalid-behavior'
  | 'invalid-scaling-rules'
  | 'invalid-stabilization-window'
  | 'invalid-select-policy'
  | 'invalid-policies'
  | 'too-many-policies'
  | 'invalid-policy'
  | 'invalid-policy-type'
  | 'invalid-policy-value'
  | 'invalid-policy-period';

export interface HpaScalingBehaviorObservation {
  code: HpaScalingBehaviorCode;
  file: string;
  line?: number;
  headSha: string;
  direction?: ScalingDirection;
  policyIndex?: number;
  evidenceLevel: 'model_inferred';
  explanation: string;
  recommendation: string;
}

const advice: Record<HpaScalingBehaviorCode, { explanation: string; recommendation: string }> = {
  'invalid-behavior': {
    explanation: 'spec.behavior must be an object when explicitly declared.',
    recommendation:
      'Provide an object with optional scaleUp and scaleDown rules, or omit behavior.',
  },
  'invalid-scaling-rules': {
    explanation: 'The scaling rules entry must be an object when explicitly declared.',
    recommendation: 'Provide an object for scaleUp/scaleDown rules, or omit the direction.',
  },
  'invalid-stabilization-window': {
    explanation: 'stabilizationWindowSeconds must be an integer between 0 and 3600 seconds.',
    recommendation: 'Set stabilizationWindowSeconds to an integer in [0, 3600], or omit it.',
  },
  'invalid-select-policy': {
    explanation: 'selectPolicy must be one of Max, Min or Disabled when explicitly declared.',
    recommendation: 'Set selectPolicy to Max, Min or Disabled, or omit it.',
  },
  'invalid-policies': {
    explanation: 'policies must be an array of scaling policy objects when explicitly declared.',
    recommendation: 'Provide an array of policy objects, or omit policies.',
  },
  'too-many-policies': {
    explanation: `The number of scaling policy entries exceeds the offline inspection bound of ${MAX_POLICIES_PER_DIRECTION}.`,
    recommendation: `Reduce policies to at most ${MAX_POLICIES_PER_DIRECTION} entries or review the remaining entries separately.`,
  },
  'invalid-policy': {
    explanation: 'Each scaling policy entry must be an object.',
    recommendation: 'Provide an object with type, value and periodSeconds.',
  },
  'invalid-policy-type': {
    explanation: 'A scaling policy type must be either Pods or Percent.',
    recommendation: 'Set policy.type to Pods or Percent.',
  },
  'invalid-policy-value': {
    explanation: 'A scaling policy value must be a positive 32-bit integer.',
    recommendation: 'Set policy.value to an integer in [1, 2147483647].',
  },
  'invalid-policy-period': {
    explanation: 'A scaling policy periodSeconds must be an integer between 1 and 1800 seconds.',
    recommendation: 'Set policy.periodSeconds to an integer in [1, 1800].',
  },
};

/**
 * Assess explicit autoscaling/v2 spec.behavior declarations on already parsed changes.
 * Pure, deterministic and internal to @ctr/review. Does not parse YAML, authenticate
 * callers, contact Kubernetes, predict performance or run load tests.
 */
export function assessHpaScalingBehavior(input: unknown): {
  observations: HpaScalingBehaviorObservation[];
} {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: HpaScalingBehaviorObservation[] = [];

  for (const change of changes) {
    if (!isPlainObject(change.manifest)) continue;
    const { manifest } = change;
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler') {
      continue;
    }

    const add = (
      code: HpaScalingBehaviorCode,
      extra?: { direction?: ScalingDirection; policyIndex?: number },
    ) => {
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        headSha,
        ...(extra?.direction === undefined ? {} : { direction: extra.direction }),
        ...(extra?.policyIndex === undefined ? {} : { policyIndex: extra.policyIndex }),
        evidenceLevel: 'model_inferred',
        ...advice[code],
      });
    };

    if (!isPlainObject(manifest.spec)) continue;
    const { behavior } = manifest.spec;
    if (behavior === undefined || behavior === null) continue;
    if (!isPlainObject(behavior)) {
      add('invalid-behavior');
      continue;
    }

    for (const direction of DIRECTIONS) {
      const rules = behavior[direction];
      if (rules === undefined || rules === null) continue;
      if (!isPlainObject(rules)) {
        add('invalid-scaling-rules', { direction });
        continue;
      }

      const windowSeconds = rules.stabilizationWindowSeconds;
      if (
        windowSeconds !== undefined &&
        windowSeconds !== null &&
        !isInt32InRange(windowSeconds, 0, MAX_STABILIZATION_WINDOW_SECONDS)
      ) {
        add('invalid-stabilization-window', { direction });
      }

      const { selectPolicy } = rules;
      if (
        selectPolicy !== undefined &&
        selectPolicy !== null &&
        (typeof selectPolicy !== 'string' || !SELECT_POLICY_VALUES.has(selectPolicy))
      ) {
        add('invalid-select-policy', { direction });
      }

      const { policies } = rules;
      if (policies === undefined || policies === null) continue;
      if (!Array.isArray(policies)) {
        add('invalid-policies', { direction });
        continue;
      }
      if (policies.length > MAX_POLICIES_PER_DIRECTION) {
        add('too-many-policies', { direction });
      }

      const limit = Math.min(policies.length, MAX_POLICIES_PER_DIRECTION);
      for (let policyIndex = 0; policyIndex < limit; policyIndex += 1) {
        const policy: unknown = policies[policyIndex];
        if (!isPlainObject(policy)) {
          add('invalid-policy', { direction, policyIndex });
          continue;
        }
        if (typeof policy.type !== 'string' || !POLICY_TYPES.has(policy.type)) {
          add('invalid-policy-type', { direction, policyIndex });
        }
        if (!isInt32InRange(policy.value, 1, MAX_INT32)) {
          add('invalid-policy-value', { direction, policyIndex });
        }
        if (!isInt32InRange(policy.periodSeconds, 1, MAX_POLICY_PERIOD_SECONDS)) {
          add('invalid-policy-period', { direction, policyIndex });
        }
      }
    }
  }

  return { observations };
}
