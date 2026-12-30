import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  AgentManifestV1Schema,
  buildSharedSpecialistPrefix,
  FindingSchema,
  type Finding,
} from '@ctr/core';
import type { RegistryModelReference, ValidatedAgentManifestRecord } from '@ctr/db';
import {
  consumeSharedPrContext,
  ReviewFindingsSchema,
  type SharedPrContextArtifactRepository,
  type TrustedSharedContextReader,
} from '@ctr/review';
import type { RegistryInvocation, RegistryRuntime } from './runtime.js';

// The registry compiler only accepts declarative schemas with no Zod checks.
// Construct this envelope from existing check-free primitives, then apply FindingSchema.
const spec = ReviewFindingsSchema.shape.findings.element;
const text = spec.shape.rule;
const findingEnvelope = spec
  .omit({
    rule: true,
    column: true,
    scope: true,
    discriminator: true,
    source: true,
  })
  .extend({
    id: text,
    fingerprint: text,
    agentId: text,
    evidenceLevel: text,
    status: text,
    headSha: text,
  });
const envelope = ReviewFindingsSchema.extend({ findings: findingEnvelope.array() });
type Envelope = {
  findings: Array<{
    id: string;
    fingerprint: string;
    agentId: string;
    title: string;
    body: string;
    severity: 'blocker' | 'high' | 'medium' | 'low' | 'info';
    evidenceLevel: string;
    confidence: number;
    file: string;
    line?: number | undefined;
    status: string;
    headSha: string;
  }>;
};

/** All fields are server-owned, obtained from committed run binding and trusted policy. */
export interface TrustedSpecialistStageBinding {
  readonly tenantId: string;
  readonly runId: string;
  readonly runAgentId: string;
  readonly headSha: string;
  readonly stage: string;
  readonly manifest: ValidatedAgentManifestRecord;
  readonly contextPolicy: 'shared-prefix-only/v1';
  readonly reference: RegistryModelReference;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly contextBudgetBytes: number;
}
export interface SpecialistStageDependencies {
  readonly reader: TrustedSharedContextReader;
  readonly repository: SharedPrContextArtifactRepository;
  /** Optional server-composed loader forwarded to consumeSharedPrContext on first artifact creation. */
  readonly requirementsLoader?: Parameters<typeof consumeSharedPrContext>[4];
  readonly runtime: Pick<RegistryRuntime, 'invoke'>;
  /** Trusted model-specific upper bound for the complete request, including schema and framing. */
  readonly preflightInputTokens: (
    request: Readonly<{
      tenantId: string;
      reference: RegistryModelReference;
      invocation: RegistryInvocation<Envelope>;
    }>,
    signal: AbortSignal,
  ) => Promise<number>;
}
export type SpecialistStageResult =
  | {
      readonly status: 'completed';
      readonly findings: readonly Finding[];
      readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
    }
  | { readonly status: 'failed' | 'cancelled' | 'timed_out'; readonly decision: 'incomplete' };
const failure = (status: 'failed' | 'cancelled' | 'timed_out'): SpecialistStageResult => ({
  status,
  decision: 'incomplete',
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const positive = (v: number, max: number) => Number.isSafeInteger(v) && v > 0 && v <= max;

/** Explicit opt-in only. Trusted binding and preflight are not authorization or quota services. */
export async function executeSpecialistStage(
  binding: TrustedSpecialistStageBinding,
  request: Readonly<{
    tenantId: string;
    runId: string;
    runAgentId: string;
    headSha: string;
    stage: string;
  }>,
  deps: SpecialistStageDependencies,
  signal?: AbortSignal,
): Promise<SpecialistStageResult> {
  if (signal?.aborted) return failure('cancelled');
  const startedAt = performance.now();
  let b: TrustedSpecialistStageBinding;
  try {
    // Snapshot before any await; do not let a caller retarget in-flight execution.
    b = structuredClone(binding);
    const manifest = AgentManifestV1Schema.safeParse(b.manifest.document);
    if (
      !manifest.success ||
      b.manifest.key !== manifest.data.key ||
      b.manifest.version !== manifest.data.version ||
      b.manifest.name !== manifest.data.name ||
      !manifest.data.outputs.includes('findings') ||
      !uuid.test(b.tenantId) ||
      !uuid.test(b.runId) ||
      !uuid.test(b.runAgentId) ||
      !uuid.test(b.manifest.id) ||
      !/^[0-9a-f]{40}$/.test(b.headSha) ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(b.stage) ||
      b.contextPolicy !== 'shared-prefix-only/v1' ||
      request.tenantId !== b.tenantId ||
      request.runId !== b.runId ||
      request.runAgentId !== b.runAgentId ||
      request.headSha !== b.headSha ||
      request.stage !== b.stage ||
      !uuid.test(b.reference.modelId) ||
      !positive(b.reference.modelVersion, Number.MAX_SAFE_INTEGER) ||
      !positive(b.timeoutMs, Math.min(30_000, manifest.data.budget.timeoutMs)) ||
      !positive(b.maxInputTokens, manifest.data.budget.maxInputTokens) ||
      !positive(b.maxOutputTokens, manifest.data.budget.maxOutputTokens) ||
      !positive(b.contextBudgetBytes, 900_000)
    )
      return failure('failed');
  } catch {
    return failure('failed');
  }
  const controller = new AbortController();
  // Private identity sentinels cannot be confused with dependency error values.
  const cancelled = new Error('stage cancelled');
  const timedOut = new Error('stage timed out');
  const invalid = new Error('invalid stage result');
  let rejectStop: (reason: Error) => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    rejectStop = reject;
  });
  const stop = (reason: Error) => {
    controller.abort(reason);
    rejectStop(reason);
  };
  const abort = () => stop(cancelled);
  const active = () => {
    if (signal?.aborted) throw cancelled;
    if (controller.signal.aborted) throw controller.signal.reason;
    if (performance.now() - startedAt >= b.timeoutMs) {
      controller.abort(timedOut);
      throw timedOut;
    }
  };
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => stop(timedOut), b.timeoutMs);
  try {
    active();
    const result = await Promise.race([
      stopped,
      (async (): Promise<SpecialistStageResult> => {
        const artifact = await consumeSharedPrContext(
          deps.reader,
          deps.repository,
          {
            tenantId: b.tenantId,
            runId: b.runId,
            expectedHeadSha: b.headSha,
            budgetBytes: b.contextBudgetBytes,
          },
          controller.signal,
          deps.requirementsLoader,
        );
        active();
        if (
          artifact.formatVersion !== 1 ||
          !artifact.encodedContext.startsWith('ctr-shared-pr-context-v1\n') ||
          Buffer.byteLength(artifact.encodedContext) !== artifact.byteLength ||
          artifact.byteLength > b.contextBudgetBytes ||
          createHash('sha256').update(artifact.encodedContext, 'utf8').digest('hex') !==
            artifact.contextHash
        )
          throw invalid;
        const invocation: RegistryInvocation<Envelope> = Object.freeze({
          promptCompatibility: 'ctr-review/v1',
          messages: Object.freeze([
            ...buildSharedSpecialistPrefix(artifact.encodedContext).map((message) =>
              Object.freeze(message),
            ),
            Object.freeze({
              role: 'user' as const,
              content: `Agent:${b.manifest.key};Head:${b.headSha};Scope:${b.manifest.document.scope}`,
            }),
          ]),
          maxOutputTokens: b.maxOutputTokens,
          structuredOutput: Object.freeze({ name: 'specialist_findings_v1', schema: envelope }),
        });
        active();
        const tokens = await deps.preflightInputTokens(
          Object.freeze({
            tenantId: b.tenantId,
            reference: Object.freeze({ ...b.reference }),
            invocation,
          }),
          controller.signal,
        );
        if (!positive(tokens, b.maxInputTokens)) throw invalid;
        active();
        const response = await deps.runtime.invoke(
          b.tenantId,
          b.reference,
          invocation,
          controller.signal,
        );
        active();
        const finishReason = response.finishReason;
        const rawOutput = response.output;
        const rawUsage = response.usage;
        if (
          finishReason !== 'stop' ||
          !rawOutput ||
          typeof rawOutput !== 'object' ||
          !rawUsage ||
          typeof rawUsage !== 'object'
        )
          throw invalid;
        const rawFindings = rawOutput.findings;
        if (!Array.isArray(rawFindings)) throw invalid;
        const findingCount = rawFindings.length;
        const inputTokens = rawUsage.inputTokens;
        const outputTokens = rawUsage.outputTokens;
        if (
          !Number.isSafeInteger(findingCount) ||
          findingCount < 0 ||
          findingCount > 1000 ||
          !Number.isSafeInteger(inputTokens) ||
          inputTokens < 0 ||
          inputTokens > b.maxInputTokens ||
          inputTokens > tokens ||
          !Number.isSafeInteger(outputTokens) ||
          outputTokens < 0 ||
          outputTokens > b.maxOutputTokens
        )
          throw invalid;
        const findingsSnapshot = new Array<unknown>(findingCount);
        for (let index = 0; index < findingCount; index += 1) {
          findingsSnapshot[index] = rawFindings[index];
        }
        const checkedOutput = envelope.safeParse({ findings: findingsSnapshot });
        if (!checkedOutput.success) throw invalid;
        const findings: Finding[] = [];
        const ids = new Set<string>();
        for (const value of checkedOutput.data.findings) {
          const parsed = FindingSchema.safeParse(value);
          if (
            !parsed.success ||
            parsed.data.agentId !== b.manifest.key ||
            parsed.data.headSha !== b.headSha ||
            parsed.data.evidenceLevel !== 'model_inferred' ||
            parsed.data.status !== 'open' ||
            ids.has(parsed.data.id)
          )
            throw invalid;
          ids.add(parsed.data.id);
          findings.push(parsed.data);
        }
        active();
        return {
          status: 'completed',
          findings,
          usage: { inputTokens, outputTokens },
        };
      })(),
    ]);
    active();
    return result;
  } catch (error) {
    return failure(
      signal?.aborted || error === cancelled
        ? 'cancelled'
        : error === timedOut
          ? 'timed_out'
          : 'failed',
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
