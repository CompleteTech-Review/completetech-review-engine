import { z } from 'zod';
import {
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from './check-run.js';
import { ComposedCheckSchema } from './publication-schema.js';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.number().int().positive().safe();
const reviewInputsSchema = z.object({
  baseSha: sha,
  effectivePolicyDigest: digest,
  reviewInputsDigest: digest,
});
const deliverySchema = z.object({
  action: z.literal('checks_requested'),
  installationId: id,
  repositoryId: id,
  headSha: sha,
});
const sourceSchema = z.object({
  installationId: id,
  repositoryId: id,
  pullRequestNumber: id,
  runId: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,128}$/)
    .refine((value) => value !== '.' && value !== '..'),
  prHeadSha: sha,
  prTreeSha: sha,
  mergeGroupHeadSha: sha,
  mergeGroupTreeSha: sha,
  reviewedInputs: reviewInputsSchema,
  mergeGroupInputs: reviewInputsSchema,
  check: ComposedCheckSchema,
});

/** Validate shared delivery and completed-source evidence before planning or dispatch. */
export function assertMergeGroupSourcePreflight(
  delivery: unknown,
  source: unknown,
): { delivery: z.infer<typeof deliverySchema>; source: z.infer<typeof sourceSchema> } {
  const event = deliverySchema.parse(delivery);
  const result = sourceSchema.parse(source);
  if (
    event.installationId !== result.installationId ||
    event.repositoryId !== result.repositoryId ||
    event.headSha !== result.mergeGroupHeadSha ||
    result.prHeadSha !== result.check.head_sha
  ) {
    throw new Error('merge group and PR result do not match');
  }
  return { delivery: event, source: result };
}

export class MergeGroupPublicationUncertainError extends Error {
  constructor(options?: ErrorOptions) {
    const cause = options?.cause;
    super(
      cause instanceof Error
        ? `merge group publication outcome is uncertain: ${cause.message}`
        : 'merge group publication outcome is uncertain',
      options,
    );
    this.name = 'MergeGroupPublicationUncertainError';
  }
}

/**
 * The caller supplies a verified delivery and a trusted, authorized association to a
 * completed PR result, full Git tree IDs and independently verified review inputs.
 * Input digests must cover the effective policy and all other review-affecting inputs,
 * respectively, and the reviewed values must be bound to the completed run. It must hold a
 * durable exclusive publication lease and reconcile prior writes before invoking this.
 * Each instance accepts 10,000 distinct attempts, including pending and failed writes.
 * Under the lease, check report.isFull() immediately before calling and replace a full
 * instance with a fresh reporter for the same writer and origin. Let pending calls drain.
 * Rotation loses local history. Keep durable intent and reconcile before any retry.
 */
export function createMergeGroupCheckReporter(writer: CheckRunWriter, dashboardOrigin: string) {
  const attempted = new Set<string>();
  const isFull = () => attempted.size >= 10_000;
  const report = async (
    delivery: unknown,
    source: unknown,
    signal?: AbortSignal,
  ): Promise<CheckRunRecord> => {
    const { delivery: event, source: result } = assertMergeGroupSourcePreflight(delivery, source);
    if (
      result.prTreeSha !== result.mergeGroupTreeSha ||
      result.reviewedInputs.baseSha !== result.mergeGroupInputs.baseSha ||
      result.reviewedInputs.effectivePolicyDigest !==
        result.mergeGroupInputs.effectivePolicyDigest ||
      result.reviewedInputs.reviewInputsDigest !== result.mergeGroupInputs.reviewInputsDigest
    ) {
      throw new Error('merge group and PR result do not match');
    }
    signal?.throwIfAborted();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId: result.runId,
      headSha: event.headSha,
      dashboardOrigin,
    });
    const key = `${event.installationId}:${event.repositoryId}:${event.headSha}`;
    if (attempted.has(key)) throw new Error('merge group publication already attempted');
    if (isFull()) throw new Error('merge group reporter capacity exceeded');
    attempted.add(key);
    try {
      await lifecycle.queue(signal);
      await lifecycle.start(signal);
      return await lifecycle.complete(
        { runId: result.runId, check: { ...result.check, head_sha: event.headSha } },
        signal,
      );
    } catch (error) {
      throw new MergeGroupPublicationUncertainError({ cause: error });
    }
  };
  report.isFull = isFull;
  return report;
}
