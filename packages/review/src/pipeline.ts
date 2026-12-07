import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  DEFAULT_POLICY,
  assessCustomInstructions,
  MAX_CUSTOM_INSTRUCTION_CODE_UNITS,
  computeAgentDecision,
  FindingSchema,
  MandatoryToolSchema,
  ModelVoteSchema,
  PolicyLayerSchema,
  ReviewEventPolicySchema,
  ReviewFailureModeSchema,
  SpecialistResultSchema,
  applyConsensusSignal,
  applyFeedbackSignal,
  deriveWorkflowState,
  resolvePolicy,
  startFindingLifecycle,
  transitionFindingLifecycle,
  type FindingLifecycle,
} from '@ctr/core';
import { MOCK_AGENT } from './mock-agent.js';
import { FingerprintAnchorError } from './fingerprint-anchor.js';
import {
  MockModelGateway,
  type MockGatewayResponse,
  type ReviewModelGateway,
} from './mock-gateway.js';
import { createReviewTelemetry, type ReviewTelemetry } from './telemetry.js';
import type {
  MockReviewResult,
  ReconciledMockReviewResult,
  ReconciliationPrior,
  ReviewInput,
} from './types.js';

const HEAD_SHA = /^[0-9a-f]{40}$/;

// Validate the public review boundary. Passing null or a misspelled mandatory-tool
// key must fail loudly rather than defaulting to "no tools" and approving the review.
const ReviewInputSchema = z
  .object({
    tenantId: z.string().min(1),
    repository: z.string().min(1),
    pullRequestNumber: z.number().int().positive(),
    headSha: z.string().regex(HEAD_SHA),
    customInstructions: z.string().max(MAX_CUSTOM_INSTRUCTION_CODE_UNITS).optional(),
    files: z.array(z.object({ path: z.string().min(1), content: z.string() })),
    policyLayers: z.array(PolicyLayerSchema).optional(),
    mandatoryTools: z.array(MandatoryToolSchema).optional(),
    votes: z.array(ModelVoteSchema).optional(),
    specialists: z.array(SpecialistResultSchema).optional(),
    humanReviewRequested: z.boolean().optional(),
    failureMode: ReviewFailureModeSchema.optional(),
    reviewEventPolicy: ReviewEventPolicySchema.optional(),
    consensusSignals: z
      .array(
        z
          .object({
            findingId: z.string().min(1),
            outcome: z.enum(['accepted', 'rejected', 'inconclusive']),
            actorType: z.enum(['agent', 'user', 'system', 'github_app']),
            actorId: z.string().min(1),
            reason: z.string().min(1).optional(),
            occurredAt: z.string().datetime({ offset: true }).optional(),
          })
          .strict(),
      )
      .optional(),
    feedbackSignals: z
      .array(
        z
          .object({
            findingId: z.string().min(1),
            signal: z.enum(['resolve', 'dismiss', 'reopen']),
            actorType: z.enum(['agent', 'user', 'system', 'github_app']),
            actorId: z.string().min(1),
            reason: z.string().min(1).optional(),
            occurredAt: z.string().datetime({ offset: true }).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export function buildRunId(
  input: Pick<ReviewInput, 'tenantId' | 'repository' | 'pullRequestNumber' | 'headSha'>,
): string {
  return createHash('sha256')
    .update(
      [input.tenantId, input.repository.toLowerCase(), input.pullRequestNumber, input.headSha].join(
        ':',
      ),
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * Run the mock agent through the mock gateway and record execution separately from
 * the merge decision. A blocking decision is a successful run, not a failed one.
 */
export async function runMockReview(
  input: ReviewInput,
  gateway: ReviewModelGateway = new MockModelGateway(),
  telemetry: ReviewTelemetry = createReviewTelemetry(),
): Promise<MockReviewResult> {
  if (!HEAD_SHA.test(input.headSha)) {
    throw new Error('headSha must be a 40-character lowercase hex commit SHA');
  }
  const parsed = ReviewInputSchema.parse(input);
  const runId = buildRunId(parsed);
  const span = telemetry.startSpan('review.run', {
    'ctr.run_id': runId,
    'ctr.tenant_id': parsed.tenantId,
    'ctr.repository': parsed.repository,
    'ctr.pull_request_number': parsed.pullRequestNumber,
    'ctr.head_sha': parsed.headSha,
    'ctr.agent_key': MOCK_AGENT.key,
    'ctr.agent_version': MOCK_AGENT.version,
  });
  telemetry.log({
    level: 'info',
    event: 'review.run.started',
    runId,
    tenantId: parsed.tenantId,
    timestamp: new Date().toISOString(),
    attributes: {
      repository: parsed.repository,
      pull_request_number: parsed.pullRequestNumber,
      head_sha: parsed.headSha,
    },
  });

  try {
    const result = await executeMockReview(parsed, gateway, telemetry, runId);
    span.setAttribute('ctr.review.outcome', result.decision.outcome);
    span.setAttribute('ctr.review.blocking', result.decision.blocking);
    span.setAttribute('ctr.review.workflow_state', result.workflowState.state);
    span.setAttribute('ctr.review.findings', result.findings.length);
    telemetry.recordCounter('ctr.review.runs', 1, {
      outcome: result.decision.outcome,
      blocking: result.decision.blocking,
    });
    telemetry.log({
      level: 'info',
      event: 'review.run.completed',
      runId,
      tenantId: parsed.tenantId,
      timestamp: new Date().toISOString(),
      attributes: {
        outcome: result.decision.outcome,
        blocking: result.decision.blocking,
        workflow_state: result.workflowState.state,
        findings: result.findings.length,
      },
    });
    span.setStatus('ok');
    return result;
  } catch (error) {
    span.recordException(error instanceof Error ? error.name : 'Error');
    span.setStatus('error', error instanceof Error ? error.name : 'Error');
    telemetry.recordCounter('ctr.review.runs', 1, { outcome: 'failed', blocking: true });
    telemetry.log({
      level: 'error',
      event: 'review.run.failed',
      runId,
      tenantId: parsed.tenantId,
      timestamp: new Date().toISOString(),
      attributes: { error: error instanceof Error ? error.name : 'Error' },
    });
    throw error;
  } finally {
    span.end();
  }
}

async function executeMockReview(
  parsed: z.infer<typeof ReviewInputSchema>,
  gateway: ReviewModelGateway,
  telemetry: ReviewTelemetry,
  runId: string,
): Promise<MockReviewResult> {
  let advisoryFindings;
  try {
    advisoryFindings =
      parsed.customInstructions === undefined
        ? []
        : assessCustomInstructions({
            text: parsed.customInstructions,
            file: 'custom-instructions',
            headSha: parsed.headSha,
          });
  } catch {
    throw new Error('Custom instruction assessment failed');
  }
  const advisoryIds = new Set(advisoryFindings.map((finding) => finding.id));
  if (
    [
      ...(parsed.consensusSignals ?? []),
      ...(parsed.feedbackSignals ?? []),
      ...(parsed.votes ?? []),
    ].some((signal) => advisoryIds.has(signal.findingId))
  ) {
    throw new Error('Signals cannot target custom instruction advisories');
  }
  const modelSpan = telemetry.startSpan('gen_ai.chat', {
    'ctr.run_id': runId,
    'ctr.tenant_id': parsed.tenantId,
    'gen_ai.operation.name': 'chat',
    'gen_ai.system': 'ctr-mock',
    'gen_ai.request.model': MOCK_AGENT.key,
  });

  let response: MockGatewayResponse;
  try {
    response = await gateway.complete({
      headSha: parsed.headSha,
      files: parsed.files,
    });
    modelSpan.setAttribute('gen_ai.usage.input_tokens', response.usage.inputTokens);
    modelSpan.setAttribute('gen_ai.usage.output_tokens', response.usage.outputTokens);
    modelSpan.setStatus('ok');
    telemetry.recordCounter('ctr.model.calls', 1, {
      'gen_ai.system': 'ctr-mock',
      'gen_ai.request.model': MOCK_AGENT.key,
      outcome: 'completed',
    });
    telemetry.recordHistogram(
      'ctr.model.tokens',
      response.usage.inputTokens + response.usage.outputTokens,
      {
        'gen_ai.system': 'ctr-mock',
        'gen_ai.request.model': MOCK_AGENT.key,
      },
    );
    telemetry.log({
      level: 'info',
      event: 'model.call.completed',
      runId,
      tenantId: parsed.tenantId,
      timestamp: new Date().toISOString(),
      attributes: {
        model: MOCK_AGENT.key,
        input_tokens: response.usage.inputTokens,
        output_tokens: response.usage.outputTokens,
      },
    });
  } catch (error) {
    modelSpan.recordException(error instanceof Error ? error.name : 'Error');
    modelSpan.setStatus('error', error instanceof Error ? error.name : 'Error');
    telemetry.recordCounter('ctr.model.calls', 1, {
      'gen_ai.system': 'ctr-mock',
      'gen_ai.request.model': MOCK_AGENT.key,
      outcome: 'failed',
    });
    throw error;
  } finally {
    modelSpan.end();
  }

  const policy = resolvePolicy(
    parsed.policyLayers ?? [{ scope: 'platform', version: 'builtin-1', values: DEFAULT_POLICY }],
  );
  const gatewayFindings = response.findings.map((finding) => FindingSchema.parse(finding));
  if (gatewayFindings.some((finding) => advisoryIds.has(finding.id))) {
    throw new Error('Gateway finding conflicts with custom instruction advisory');
  }
  const findings = [...gatewayFindings, ...advisoryFindings];
  const decision = computeAgentDecision({
    findings,
    mandatoryTools: parsed.mandatoryTools,
    votes: parsed.votes,
    policy: policy.values,
  });
  let workflowState = deriveWorkflowState({
    decision,
    specialists: parsed.specialists,
    requiredSpecialists: policy.values.mandatoryAgents,
    humanReviewRequested: parsed.humanReviewRequested ?? false,
  });
  // Sample one wall-clock timestamp for all generated lifecycle transitions of a single
  // assessment (detection, verification, confirmation, and generated vote disagreement)
  // so a backward clock adjustment mid-assessment cannot invert generated events.
  // Explicit input timestamps on caller consensus/feedback signals stay untouched and
  // are still checked by the shared lifecycle chronology validation.
  const assessmentOccurredAt = new Date().toISOString();
  const lifecycleByFinding = new Map<string, FindingLifecycle>();
  for (const finding of findings) {
    if (lifecycleByFinding.has(finding.id)) {
      continue;
    }
    let lifecycle = startFindingLifecycle({
      findingId: finding.id,
      actorType: 'agent',
      actorId: finding.agentId,
      occurredAt: assessmentOccurredAt,
    });
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to: 'verification',
      actorType: 'agent',
      actorId: finding.agentId,
      reason: 'Evidence evaluated.',
      occurredAt: assessmentOccurredAt,
    });

    // Evidence-backed findings are confirmed; model-inferred findings stay in
    // verification until stronger evidence or an explicit human/consensus decision.
    if (finding.evidenceLevel !== 'model_inferred') {
      lifecycle = transitionFindingLifecycle(lifecycle, {
        to: 'confirmed',
        actorType: 'agent',
        actorId: 'policy',
        reason: 'Evidence-backed finding.',
        occurredAt: assessmentOccurredAt,
      });
    }
    lifecycleByFinding.set(finding.id, lifecycle);
  }
  const lifecycles = [...lifecycleByFinding.values()];

  const disagreeingFindings = new Set(
    (parsed.votes ?? []).filter((vote) => vote.vote === 'disagree').map((vote) => vote.findingId),
  );
  for (let index = 0; index < lifecycles.length; index += 1) {
    const lifecycle = lifecycles[index]!;
    if (!disagreeingFindings.has(lifecycle.findingId)) {
      continue;
    }
    if (
      lifecycle.state === 'verification' ||
      lifecycle.state === 'confirmed' ||
      lifecycle.state === 'published'
    ) {
      lifecycles[index] = applyConsensusSignal(lifecycle, {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'verifier',
        reason: 'Model votes disagree.',
        occurredAt: assessmentOccurredAt,
      });
    }
  }

  for (const consensus of parsed.consensusSignals ?? []) {
    const index = lifecycles.findIndex((lifecycle) => lifecycle.findingId === consensus.findingId);
    if (index < 0) {
      throw new Error(`consensus references unknown finding ${consensus.findingId}`);
    }
    lifecycles[index] = applyConsensusSignal(lifecycles[index]!, {
      outcome: consensus.outcome,
      actorType: consensus.actorType,
      actorId: consensus.actorId,
      reason: consensus.reason,
      occurredAt: consensus.occurredAt,
    });
  }

  for (const feedback of parsed.feedbackSignals ?? []) {
    const index = lifecycles.findIndex((lifecycle) => lifecycle.findingId === feedback.findingId);
    if (index < 0) {
      throw new Error(`feedback references unknown finding ${feedback.findingId}`);
    }
    lifecycles[index] = applyFeedbackSignal(lifecycles[index]!, {
      signal: feedback.signal,
      actorType: feedback.actorType,
      actorId: feedback.actorId,
      reason: feedback.reason,
      occurredAt: feedback.occurredAt,
    });
  }

  // Explicit inconclusive consensus is a run-level nonapproval signal, independent
  // of model votes and human-review requests. Like dissenting votes, it remains
  // sticky if later consensus/feedback resolves the finding lifecycle. Only
  // downgrade passing readiness so required-work and existing block precedence
  // (and their original reasons) remain intact.
  if (
    parsed.consensusSignals?.some((signal) => signal.outcome === 'inconclusive') &&
    (workflowState.state === 'approved' || workflowState.state === 'approved_with_notes')
  ) {
    workflowState = {
      ...workflowState,
      state: 'disputed',
      blocking: true,
      requiresHuman: true,
      reasons: [...workflowState.reasons, 'explicit consensus was inconclusive'],
    };
  }

  return {
    runId,
    fingerprintIdentity:
      advisoryFindings.length > 0 ? null : (response.fingerprintIdentity ?? null),
    ...(parsed.customInstructions === undefined
      ? {}
      : {
          instructionAssessment: {
            sourceKind: 'mock_input' as const,
            file: 'custom-instructions' as const,
            headSha: parsed.headSha,
            producer: 'custom-instruction-assessment' as const,
            version: 'ctr-custom-instruction/v1' as const,
            findingIds: advisoryFindings.map((finding) => finding.id),
          },
        }),
    tenantId: parsed.tenantId,
    repository: parsed.repository,
    pullRequestNumber: parsed.pullRequestNumber,
    headSha: parsed.headSha,
    execution: {
      status: 'completed',
      agent: { key: MOCK_AGENT.key, version: MOCK_AGENT.version },
      usage: response.usage,
    },
    findings,
    policy,
    decision: {
      outcome: decision.outcome,
      blocking: decision.blocking,
      reasons: decision.reasons,
      evaluations: decision.findingEvaluations,
      mandatoryTools: decision.mandatoryTools,
      voteSummary: decision.voteSummary,
      voteSummaries: decision.voteSummaries,
    },
    lifecycles,
    workflowState,
    failureMode: parsed.failureMode ?? 'fail_closed',
    reviewEventPolicy: parsed.reviewEventPolicy ?? 'comment_only',
  };
}

/** Offline supplied-snapshot annotations never change review or publication decisions. */
export async function runMockReviewWithReconciliation(
  input: ReviewInput,
  prior: ReconciliationPrior,
): Promise<ReconciledMockReviewResult> {
  // Snapshot plain data before any await. Accessor rejection is consistency protection,
  // not a hostile-proxy sandbox.
  let nodes = 0;
  let metadataBytes = 0;
  let sourceBytes = 0;
  const validString = (s: string) => {
    if (s.includes('\0')) return false;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const d = s.charCodeAt(++i);
        if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
      } else if (c >= 0xdc00 && c <= 0xdfff) return false;
    }
    return true;
  };
  type CopyRole =
    | 'current-root'
    | 'files'
    | 'file'
    | 'current-content'
    | 'prior-root'
    | 'prior-content'
    | 'metadata';
  const copy = (v: unknown, depth: number, role: CopyRole): unknown => {
    if (++nodes > 100000 || depth > 16) throw new TypeError('Invalid reconciliation input');
    if (typeof v === 'string') {
      const source = role === 'current-content' || role === 'prior-content';
      if (source && v.length > 512 * 1024) throw new TypeError('Invalid reconciliation input');
      if (role === 'current-content' && sourceBytes + v.length > 4 * 1024 * 1024)
        throw new TypeError('Invalid reconciliation input');
      if (!source && metadataBytes + v.length > 65536)
        throw new TypeError('Invalid reconciliation input');
      if (!validString(v)) throw new TypeError('Invalid reconciliation input');
      const bytes = Buffer.byteLength(v);
      if (source && bytes > 512 * 1024) throw new TypeError('Invalid reconciliation input');
      if (role === 'current-content') {
        sourceBytes += bytes;
        if (sourceBytes > 4 * 1024 * 1024) throw new TypeError('Invalid reconciliation input');
      } else if (!source) {
        metadataBytes += bytes;
        if (metadataBytes > 65536) throw new TypeError('Invalid reconciliation input');
      }
      return v;
    }
    if (v === null || typeof v === 'boolean' || v === undefined) return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v !== 'object') throw new TypeError('Invalid reconciliation input');
    const a = Array.isArray(v),
      proto = Object.getPrototypeOf(v);
    if (a ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      throw new TypeError('Invalid reconciliation input');
    if (role === 'files') {
      if (!a) throw new TypeError('Invalid reconciliation input');
      const length = Object.getOwnPropertyDescriptor(v, 'length');
      if (
        !length ||
        !('value' in length) ||
        !Number.isSafeInteger(length.value) ||
        length.value > 100
      )
        throw new TypeError('Invalid reconciliation input');
    }
    const keys = Reflect.ownKeys(v);
    if (keys.length > 100001 || keys.some((k) => typeof k !== 'string'))
      throw new TypeError('Invalid reconciliation input');
    if (a) {
      const length = Object.getOwnPropertyDescriptor(v, 'length');
      if (
        !length ||
        !('value' in length) ||
        !Number.isSafeInteger(length.value) ||
        length.value < 0 ||
        keys.length !== length.value + 1
      )
        throw new TypeError('Invalid reconciliation input');
      for (let i = 0; i < length.value; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !('value' in d) || !d.enumerable)
          throw new TypeError('Invalid reconciliation input');
      }
    }
    const out: Record<string, unknown> | unknown[] = a ? [] : {};
    for (const key of keys as string[]) {
      if (a && key === 'length') continue;
      if (
        a &&
        (!/^(0|[1-9][0-9]*)$/.test(key) ||
          Number(key) >= (v as unknown[]).length ||
          String(Number(key)) !== key)
      )
        throw new TypeError('Invalid reconciliation input');
      if (metadataBytes + key.length > 65536 || !validString(key))
        throw new TypeError('Invalid reconciliation input');
      metadataBytes += Buffer.byteLength(key);
      if (metadataBytes > 65536 || key === '__proto__')
        throw new TypeError('Invalid reconciliation input');
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d || !('value' in d) || !d.enumerable)
        throw new TypeError('Invalid reconciliation input');
      const childRole: CopyRole =
        role === 'current-root' && key === 'files'
          ? 'files'
          : role === 'files'
            ? 'file'
            : role === 'file' && key === 'content'
              ? 'current-content'
              : role === 'prior-root' && key === 'content'
                ? 'prior-content'
                : 'metadata';
      Object.defineProperty(out, key, {
        value: copy(d.value, depth + 1, childRole),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };
  let current: ReviewInput, history: ReconciliationPrior;
  try {
    current = ReviewInputSchema.parse(copy(input, 0, 'current-root')) as ReviewInput;
    history = copy(prior, 0, 'prior-root') as ReconciliationPrior;
    const priorKeys = [
      'tenantId',
      'repository',
      'pullRequestNumber',
      'headSha',
      'path',
      'content',
      'fingerprint',
      'state',
      'agentKey',
      'rule',
      'algorithm',
      'anchorCodec',
    ];
    if (
      !history ||
      Object.keys(history).length !== priorKeys.length ||
      priorKeys.some((k) => !Object.hasOwn(history, k))
    )
      throw 0;
    if (
      !HEAD_SHA.test(history.headSha) ||
      !HEAD_SHA.test(current.headSha) ||
      history.headSha === current.headSha ||
      history.tenantId !== current.tenantId ||
      history.repository !== current.repository ||
      history.pullRequestNumber !== current.pullRequestNumber ||
      history.agentKey !== 'mock-reviewer' ||
      history.rule !== 'security/no-eval' ||
      history.algorithm !== 'ctr-finding/v2' ||
      history.anchorCodec !== 'typescript-5.9.3/ast-v1' ||
      !/^[0-9a-f]{32}$/.test(history.fingerprint) ||
      !['open', 'resolved'].includes(history.state) ||
      typeof history.path !== 'string' ||
      !history.path ||
      typeof history.content !== 'string' ||
      !Array.isArray(current.files) ||
      current.files.length > 100
    )
      throw 0;
  } catch {
    throw new TypeError('Invalid reconciliation input');
  }
  const result = await runMockReview(current);
  const base = {
    basis: 'supplied-snapshots-and-caller-asserted-history' as const,
    priorHeadSha: history.headSha,
    currentHeadSha: current.headSha,
    fingerprint: history.fingerprint,
    path: history.path,
  };
  const file = current.files.find((f) => f.path === history.path);
  if (!file || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(history.path))
    return {
      ...result,
      reconciliation: { ...base, classification: 'unknown', reason: 'current_unavailable' },
    };
  try {
    const { observeReconciliationTarget } = await import('./fingerprint-anchor.js');
    const [before, after] = await observeReconciliationTarget(
      history.path,
      history.content,
      file.content,
      history.fingerprint,
    );
    if (before === null)
      return {
        ...result,
        reconciliation: { ...base, classification: 'unknown', reason: 'target_unverified' },
      };
    if (after !== null)
      return {
        ...result,
        reconciliation: {
          ...base,
          classification: history.state === 'resolved' ? 'regressed' : 'unchanged',
          reason: 'matched',
          currentLine: after,
        },
      };
    return {
      ...result,
      reconciliation: {
        ...base,
        classification: history.state === 'resolved' ? 'unchanged' : 'resolved_in_observed_scope',
        reason: 'absent',
      },
    };
  } catch (error) {
    return {
      ...result,
      reconciliation: {
        ...base,
        classification: 'unknown',
        reason:
          error instanceof FingerprintAnchorError && error.code === 'RESOURCE_LIMIT'
            ? 'resource_limit'
            : 'observation_failed',
      },
    };
  }
}
