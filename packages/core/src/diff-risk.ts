import { z } from 'zod';
import { compareCodepoints } from './ordering.js';
import { CHANGED_AREAS, ChangedAreaSchema, classifyChangedAreas } from './routing-areas.js';

const MAX_PATH_BYTES = 4096;
// The capture-only profile allows up to 300 files with current and previous paths.
const MAX_PATHS = 600;
const MAX_SENSITIVITY_KEYS = 100;
const INVALID_PATH = 'Expected a bounded repository-relative file path';
const encoder = new TextEncoder();
const PathSchema = z
  .string()
  .max(MAX_PATH_BYTES)
  // Canonical Git paths can contain a literal colon. A backslash alias cannot specify a drive.
  .refine((value) => !value.includes('\\') || !/^(?:\.[/\\])*[a-z]:/i.test(value), {
    message: INVALID_PATH,
  })
  .transform((value) => value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''))
  .refine(
    (value) =>
      !/[\p{Cc}\uD800-\uDFFF]/u.test(value) &&
      !value.split('/').some((part) => part === '' || part === '.' || part === '..') &&
      encoder.encode(value).length <= MAX_PATH_BYTES,
    { message: INVALID_PATH },
  );

// Canonicalize negative zero so semantically identical inputs record the same number.
const CountSchema = z
  .int()
  .nonnegative()
  .transform((value) => (value === 0 ? 0 : value));
const KeySchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}(?![\s\S])/);
const InputSchema = z
  .strictObject({
    paths: z.array(PathSchema).max(MAX_PATHS),
    changedLines: CountSchema,
    sensitivity: KeySchema,
  })
  .refine(({ paths, changedLines }) => paths.length > 0 || changedLines === 0, {
    path: ['changedLines'],
    message: 'A positive changed-line count requires at least one changed path',
  });

const RubricSchema = z.strictObject({
  method: z.literal('weighted-sum-v1'),
  version: KeySchema,
  areaWeights: z
    .array(z.strictObject({ area: ChangedAreaSchema, weight: CountSchema }))
    .length(CHANGED_AREAS.length)
    .refine((rows) => new Set(rows.map(({ area }) => area)).size === rows.length, {
      message: 'Specify one weight for each changed area',
    }),
  perChangedLine: CountSchema,
  sensitivityWeights: z
    .array(z.strictObject({ key: KeySchema, weight: CountSchema }))
    .min(1)
    .max(MAX_SENSITIVITY_KEYS)
    .refine((rows) => new Set(rows.map(({ key }) => key)).size === rows.length, {
      message: 'Sensitivity keys must be unique',
    }),
});

export type DiffRiskInput = z.input<typeof InputSchema>;
export type DiffRiskRubric = z.input<typeof RubricSchema>;

/**
 * Evaluate an explicitly supplied rubric against change metadata and return the
 * normalized inputs and weights needed to replay the score.
 */
export function scoreDiffRisk(input: DiffRiskInput, rubric: DiffRiskRubric) {
  const { paths, changedLines, sensitivity } = InputSchema.parse(input);
  const weights = RubricSchema.parse(rubric);
  const sensitivityWeight = weights.sensitivityWeights.find(({ key }) => key === sensitivity);
  if (sensitivityWeight === undefined) {
    throw new RangeError('Sensitivity key is missing from the rubric');
  }

  const { files, areas, taxonomyVersion } = classifyChangedAreas(paths);
  const changedAreas = new Set(areas.map(({ area }) => area));
  const pathScore = weights.areaWeights
    .filter(({ area }) => changedAreas.has(area))
    .reduce((sum, { weight }) => sum + weight, 0);
  const score = pathScore + changedLines * weights.perChangedLine + sensitivityWeight.weight;
  if (!Number.isSafeInteger(score)) {
    throw new RangeError('Diff risk score exceeds the safe integer range');
  }

  weights.areaWeights.sort((left, right) => compareCodepoints(left.area, right.area));
  weights.sensitivityWeights.sort((left, right) => compareCodepoints(left.key, right.key));
  return {
    score,
    inputs: { paths: files.map(({ path }) => path), changedLines, sensitivity },
    taxonomyVersion,
    areas: [...changedAreas],
    rubric: weights,
  };
}
