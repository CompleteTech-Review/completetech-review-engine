import { z } from 'zod';
import {
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from './check-run.js';
import { ComposedCheckSchema } from './publication-schema.js';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const runIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,128}$/)
  .refine((value) => value !== '.' && value !== '..');
const receiptSchema = z.object({ agentId: z.string().min(1), headSha: sha });
const executionSchema = z.object({
  kind: z.literal('scoped'),
  headSha: sha,
  completed: z.array(receiptSchema),
  unfinished: z.array(
    z.object({
      agentId: z.string().min(1),
      reason: z.enum(['cancelled', 'failed', 'mismatched_receipt']),
    }),
  ),
});

export interface ScopedMergeCheckHandoffInput {
  readonly runId: string;
  readonly headSha: string;
  /** Complete scoped selection from the trusted planner. */
  readonly expectedAgentIds: readonly string[];
  /** Result from createMergeGroupScopedExecution. */
  readonly execution: unknown;
  /** Fresh authorization decision bound by the caller to this run and merge-group head. */
  readonly decision: Readonly<{ runId: string; headSha: string; issuedAt: string }>;
  /** Independently composed aggregate. Execution receipts never supply its conclusion. */
  readonly aggregate: unknown;
}

export interface ScopedMergeCheckHandoffOptions {
  readonly dashboardOrigin: string;
  readonly now?: () => Date;
}

const MAX_DECISION_AGE_MS = 5 * 60 * 1000;

/**
 * Publish an independently composed aggregate after complete scoped work. Trusted callers
 * authenticate the run, plan, receipts, fresh group-bound decision and aggregate provenance.
 */
export function createScopedMergeCheckHandoff(
  writer: CheckRunWriter,
  options: ScopedMergeCheckHandoffOptions,
) {
  return async function handoff(
    input: ScopedMergeCheckHandoffInput,
    signal?: AbortSignal,
  ): Promise<CheckRunRecord> {
    const runId = runIdSchema.parse(input?.runId);
    const headSha = sha.parse(input?.headSha);
    const execution = executionSchema.parse(input?.execution);
    if (execution.headSha !== headSha)
      throw new Error('scoped execution does not match the merge-group head');
    if (
      !Array.isArray(input.expectedAgentIds) ||
      input.expectedAgentIds.some((id) => typeof id !== 'string' || !id)
    ) {
      throw new Error('expected scoped agent plan is invalid');
    }
    const expected = new Set(input.expectedAgentIds);
    if (expected.size !== input.expectedAgentIds.length)
      throw new Error('expected scoped agent plan contains duplicates');
    if (execution.unfinished.length !== 0 || execution.completed.length !== expected.size) {
      throw new Error('scoped execution is incomplete');
    }
    const seen = new Set<string>();
    for (const receipt of execution.completed) {
      if (
        !expected.has(receipt.agentId) ||
        seen.has(receipt.agentId) ||
        receipt.headSha !== headSha
      ) {
        throw new Error('scoped receipts do not exactly match the expected plan');
      }
      seen.add(receipt.agentId);
    }
    if (seen.size !== expected.size)
      throw new Error('scoped receipts do not exactly match the expected plan');

    const decision = z
      .object({ runId: runIdSchema, headSha: sha, issuedAt: z.string().datetime({ offset: true }) })
      .parse(input.decision);
    const now = (options.now ?? (() => new Date()))().getTime();
    const issuedAt = Date.parse(decision.issuedAt);
    if (
      decision.runId !== runId ||
      decision.headSha !== headSha ||
      !Number.isFinite(now) ||
      issuedAt > now ||
      now - issuedAt > MAX_DECISION_AGE_MS
    ) {
      throw new Error('group-bound decision is stale or does not match the run');
    }
    const aggregate = ComposedCheckSchema.parse(input.aggregate);
    if (aggregate.status !== 'completed' || aggregate.head_sha !== headSha) {
      throw new Error('composed aggregate does not match the merge-group head');
    }

    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: options.dashboardOrigin,
      ...(options.now ? { now: options.now } : {}),
    });
    await lifecycle.queue(signal);
    await lifecycle.start(signal);
    return lifecycle.complete({ runId, check: aggregate }, signal);
  };
}
