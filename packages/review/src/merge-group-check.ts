import { z } from 'zod';
import {
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from './check-run.js';
import { ComposedCheckSchema } from './publication-schema.js';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const id = z.number().int().positive().safe();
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
  check: ComposedCheckSchema,
});

/**
 * The caller supplies a verified delivery and a trusted, authorized association to a
 * completed PR result and full Git tree IDs obtained from GitHub. It must hold a
 * durable exclusive publication lease and reconcile prior writes before invoking this.
 * This in-process guard is not a replacement for durable idempotency.
 */
export function createMergeGroupCheckReporter(writer: CheckRunWriter, dashboardOrigin: string) {
  const attempted = new Set<string>();
  return async (
    delivery: unknown,
    source: unknown,
    signal?: AbortSignal,
  ): Promise<CheckRunRecord> => {
    const event = deliverySchema.parse(delivery);
    const result = sourceSchema.parse(source);
    if (
      event.installationId !== result.installationId ||
      event.repositoryId !== result.repositoryId ||
      event.headSha !== result.mergeGroupHeadSha ||
      result.prHeadSha !== result.check.head_sha ||
      result.prTreeSha !== result.mergeGroupTreeSha
    ) {
      throw new Error('merge group and PR result do not match');
    }
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId: result.runId,
      headSha: event.headSha,
      dashboardOrigin,
    });
    const key = `${event.installationId}:${event.repositoryId}:${event.headSha}`;
    if (attempted.has(key)) throw new Error('merge group publication already attempted');
    if (attempted.size >= 10000) throw new Error('merge group reporter capacity exceeded');
    attempted.add(key);
    await lifecycle.queue(signal);
    await lifecycle.start(signal);
    return lifecycle.complete(
      { runId: result.runId, check: { ...result.check, head_sha: event.headSha } },
      signal,
    );
  };
}
