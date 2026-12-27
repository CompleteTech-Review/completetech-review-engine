import { z } from 'zod';

const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  changes: z
    .array(
      z.strictObject({
        file: z
          .string()
          .max(1024)
          .refine((file) => file.trim().length > 0),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(100),
});

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value <= 2147483647;

type Code =
  | 'invalid-target'
  | 'target-unverified'
  | 'min-omitted'
  | 'max-omitted'
  | 'invalid-min'
  | 'invalid-max'
  | 'inverted-bounds'
  | 'scale-to-zero-unknown';
const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'invalid-target': {
    explanation: 'The scale target identity is incomplete or invalid.',
    recommendation: 'Supply a nonempty apiVersion, kind and name in scaleTargetRef.',
  },
  'target-unverified': {
    explanation:
      'The target identity is supplied, but its existence and scaling support are unknown.',
    recommendation: 'Verify the target and its scale subresource in the deployment environment.',
  },
  'min-omitted': {
    explanation: 'minReplicas is unset; its effective value depends on defaulting.',
    recommendation: 'Confirm the effective default or specify a minimum.',
  },
  'max-omitted': {
    explanation: 'maxReplicas is omitted.',
    recommendation: 'Specify a positive integer maximum.',
  },
  'invalid-min': {
    explanation: 'minReplicas must be a nonnegative 32-bit integer.',
    recommendation: 'Specify a nonnegative integer minimum within the 32-bit range.',
  },
  'invalid-max': {
    explanation: 'maxReplicas must be a positive 32-bit integer.',
    recommendation: 'Specify a positive integer maximum within the 32-bit range.',
  },
  'inverted-bounds': {
    explanation: 'The explicit minimum exceeds the explicit maximum.',
    recommendation: 'Set the minimum no higher than the maximum.',
  },
  'scale-to-zero-unknown': {
    explanation:
      'A zero minimum requires cluster and metric prerequisites that cannot be established from this manifest alone.',
    recommendation:
      'Verify scale-to-zero support, feature configuration and suitable metrics in the deployment environment.',
  },
};

/** Assess supplied parsed changes; the caller authorizes and binds the input to the review head. */
export function assessHpaBaseline(input: unknown) {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: Array<{
    code: Code;
    file: string;
    line?: number;
    headSha: string;
    evidenceLevel: 'model_inferred';
    explanation: string;
    recommendation: string;
  }> = [];
  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const spec = object(manifest.spec);
    const target = object(spec.scaleTargetRef);
    const add = (code: Code) =>
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        headSha,
        evidenceLevel: 'model_inferred',
        ...advice[code],
      });
    if (!nonempty(target.apiVersion) || !nonempty(target.kind) || !nonempty(target.name))
      add('invalid-target');
    else add('target-unverified');
    const min = spec.minReplicas;
    const max = spec.maxReplicas;
    if (min === undefined || min === null) add('min-omitted');
    else if (!integer(min) || min < 0) add('invalid-min');
    else if (min === 0) add('scale-to-zero-unknown');
    if (max === undefined) add('max-omitted');
    else if (!integer(max) || max < 1) add('invalid-max');
    if (integer(min) && min >= 0 && integer(max) && max >= 1 && min > max) add('inverted-bounds');
  }
  return { observations };
}
