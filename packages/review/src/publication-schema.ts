import {
  CheckConclusionSchema,
  MAX_PUBLISHED_TEXT_LIMIT,
  ReviewEventPolicySchema,
  ReviewEventSchema,
} from '@ctr/core';
import { z } from 'zod';
import { validPath } from './diff-position.js';

// Branch protection and rulesets match this stable aggregate check name.
export const AGGREGATE_CHECK_NAME = 'CompleteTech Review' as const;

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const positiveInteger = z.number().int().positive().safe();
const withinCodePoints = (value: string, limit: number): boolean => {
  if (value.length <= limit) return true;
  let count = 0;
  for (const _point of value) {
    if (++count > limit) return false;
  }
  return true;
};
const boundedText = z.string().refine((value) => withinCodePoints(value, MAX_PUBLISHED_TEXT_LIMIT));
// Match the check transport's output validation; title and summary are required,
// text may be empty, and no field may contain NUL.
const checkTitle = z
  .string()
  .min(1)
  .refine((value) => !value.includes('\0') && withinCodePoints(value, 255));
const checkSummary = z
  .string()
  .min(1)
  .refine((value) => !value.includes('\0'));
const checkText = z.string().refine((value) => !value.includes('\0'));
const boundedCheckSummary = checkSummary.refine((value) =>
  withinCodePoints(value, MAX_PUBLISHED_TEXT_LIMIT),
);
const boundedCheckText = checkText.refine((value) =>
  withinCodePoints(value, MAX_PUBLISHED_TEXT_LIMIT),
);
const comment = z.strictObject({
  path: z.string().refine(validPath),
  line: positiveInteger,
  side: z.enum(['LEFT', 'RIGHT']),
  body: boundedText,
});
const position = z.union([
  comment,
  comment
    .extend({ start_line: positiveInteger, start_side: z.enum(['LEFT', 'RIGHT']) })
    .refine((value) => value.start_side === value.side && value.start_line <= value.line),
]);

export const ReviewOutputSchema = z.strictObject({
  event: ReviewEventSchema,
  commit_id: sha,
  body: boundedText,
  comments: z.array(position),
});

// The lifecycle bounds summary and text after parsing; this input schema accepts
// longer strings so it can preserve the documented truncation behavior.
export const ComposedCheckSchema = z.strictObject({
  name: z.literal(AGGREGATE_CHECK_NAME),
  head_sha: sha,
  status: z.literal('completed'),
  conclusion: CheckConclusionSchema,
  output: z.strictObject({ title: checkTitle, summary: checkSummary, text: checkText }),
});

export const BoundedCheckOutputSchema = z.strictObject({
  title: checkTitle,
  summary: boundedCheckSummary,
  text: boundedCheckText,
});

const identity = z.strictObject({
  runId: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,128}$/)
    .refine((id) => id !== '.' && id !== '..'),
  headSha: sha,
});

export function assertPublicationIdentity(value: unknown): void {
  identity.parse(value);
}

// The dry-run artifact contains additional diagnostic fields. Only these
// publication fields can be passed to a writer.
const publication = z.object({
  ...identity.shape,
  dryRun: z.literal(true),
  writes: z.array(z.never()).length(0),
  repository: z.string().min(1),
  pullRequestNumber: positiveInteger,
  reviewEventPolicy: ReviewEventPolicySchema,
  summary: z.object({
    reviewKey: z.string(),
    runId: identity.shape.runId,
    headSha: sha,
    reviewEvent: ReviewEventSchema,
    reviewEventPolicy: ReviewEventPolicySchema,
    checkConclusion: CheckConclusionSchema,
  }),
  review: ReviewOutputSchema,
  check: ComposedCheckSchema,
});

/** Validate the exact rendered review and check fields plus their shared identity. */
export function parsePublicationOutputs(value: unknown) {
  const parsed = publication.parse(value);
  const { runId, headSha, summary, review, check } = parsed;
  BoundedCheckOutputSchema.parse(check.output);
  if (review.commit_id !== headSha || check.head_sha !== headSha || summary.headSha !== headSha)
    throw new Error('publication outputs do not match the run head');
  if (summary.reviewKey !== `run:${runId}` || summary.runId !== runId)
    throw new Error('invalid review key');
  if (
    summary.reviewEvent !== review.event ||
    summary.checkConclusion !== check.conclusion ||
    summary.reviewEventPolicy !== parsed.reviewEventPolicy
  )
    throw new Error('publication outputs do not match the summary');
  return parsed;
}

/** Only the v1 COMMENT policy may cross a local writer boundary. */
export function parsePersistablePublicationOutputs(value: unknown) {
  const parsed = parsePublicationOutputs(value);
  if (parsed.review.event !== 'COMMENT' || parsed.reviewEventPolicy !== 'comment_only')
    throw new Error('v1 publication requires a COMMENT under the comment-only policy');
  return parsed;
}
