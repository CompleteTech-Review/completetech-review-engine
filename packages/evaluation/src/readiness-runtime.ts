import {
  runMockReview,
  renderDryRunPayload,
  type ReviewInput,
  type ReviewTelemetry,
} from '@ctr/review';
import type { Finding } from '@ctr/core';
import {
  loadReadinessCorpus,
  parseReadinessCorpus,
  type ReadinessCase,
  type ReadinessExpectation,
} from './readiness-corpus.js';

const headSha = 'a'.repeat(40);
const findingId = 'readiness-synthetic-finding';
const telemetry: ReviewTelemetry = {
  startSpan: () => ({ setAttribute() {}, setStatus() {}, recordException() {}, end() {} }),
  recordCounter() {},
  recordHistogram() {},
  log() {},
};
export interface ReadinessCaseResult {
  readonly caseId: string;
  readonly class: ReadinessCase['class'];
  readonly policyTestcaseStatus: 'matched' | 'mismatched';
  readonly expected: ReadinessExpectation;
  readonly actual: ReadinessExpectation;
  readonly mismatches: readonly (keyof ReadinessExpectation)[];
  readonly engineExecutionStatus: 'completed';
  readonly workflowApproved: boolean;
  readonly lifecycleStates: readonly string[];
  readonly reasons: readonly string[];
}
export interface ReadinessReport {
  readonly version: 1;
  readonly profile: 'readiness-policy-v1';
  readonly evidence: 'offline-synthetic-mocked-provider';
  readonly policyFloor: {
    readonly requiredMatchRate: 1;
    readonly status: 'passed' | 'failed';
    readonly matchedCases: number;
    readonly totalCases: number;
  };
  readonly reviewedWorkflows: { readonly approved: number; readonly nonapproved: number };
  readonly publication: {
    readonly dryRun: true;
    readonly actualWrites: 0;
    readonly approvePlans: number;
  };
  readonly modelQuality: {
    readonly status: 'not_measured';
    readonly precision: null;
    readonly recall: null;
  };
  readonly cases: readonly ReadinessCaseResult[];
}

async function replay(c: ReadinessCase, index: number): Promise<ReadinessCaseResult> {
  const finding: Finding = {
    id: findingId,
    fingerprint: findingId,
    agentId: 'synthetic-agent',
    title: 'Independently authored synthetic readiness signal',
    body: 'Offline policy fixture; no provider inference was performed.',
    severity: c.input.finding === 'advisory' ? 'low' : 'blocker',
    evidenceLevel: c.input.finding === 'model_inferred_blocker' ? 'model_inferred' : 'static_tool',
    confidence: 1,
    file: 'synthetic.ts',
    line: 1,
    status: 'open',
    headSha,
  };
  const work = c.input.requiredWork;
  const input: ReviewInput = {
    tenantId: 'synthetic-readiness-tenant',
    repository: 'synthetic/readiness-policy',
    pullRequestNumber: index + 1,
    headSha,
    files: [],
    failureMode: c.input.failureMode,
    reviewEventPolicy: c.input.reviewEventPolicy,
    // A policy-declared specialist absent from supplied results must be detected by core.
    ...(work.endsWith('_specialist')
      ? {
          policyLayers: [
            {
              scope: 'repository',
              version: 'synthetic-required-v1',
              values: { mandatoryAgents: ['synthetic-required'] },
            },
          ],
          specialists:
            work === 'failed_specialist'
              ? [{ agentId: 'synthetic-required', required: true, status: 'failed' }]
              : [],
        }
      : {}),
    ...(work.endsWith('_tool')
      ? {
          mandatoryTools: [
            {
              tool: 'synthetic-required-tool',
              required: true,
              status: work === 'failed_tool' ? 'failed' : 'missing',
            },
          ],
        }
      : {}),
    consensusSignals: c.input.consensus.map((outcome) => ({
      findingId,
      outcome,
      actorType: 'agent',
      actorId: 'synthetic-arbiter',
    })),
  };
  const result = await runMockReview(
    input,
    {
      async complete() {
        return {
          findings: c.input.finding === 'none' ? [] : [finding],
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
    telemetry,
  );
  const publication = renderDryRunPayload(result);
  if (!publication.dryRun || publication.writes.length)
    throw new Error('Readiness replay unsafe_publication');
  const actual: ReadinessExpectation = {
    workflowState: result.workflowState.state,
    checkConclusion: publication.check.conclusion,
    reviewEvent: publication.review.event,
    completion: publication.summary.completion,
    blocking: result.workflowState.blocking,
    requiresHuman: result.workflowState.requiresHuman,
  };
  const mismatches = (Object.keys(c.expected) as (keyof ReadinessExpectation)[]).filter(
    (key) => c.expected[key] !== actual[key],
  );
  return {
    caseId: c.id,
    class: c.class,
    policyTestcaseStatus: mismatches.length ? 'mismatched' : 'matched',
    expected: c.expected,
    actual,
    mismatches,
    engineExecutionStatus: result.execution.status,
    workflowApproved:
      actual.workflowState === 'approved' || actual.workflowState === 'approved_with_notes',
    lifecycleStates: result.lifecycles.map((lifecycle) => lifecycle.state),
    reasons: result.workflowState.reasons,
  };
}

/** A matched failed/incomplete/disputed review passes only the policy testcase. */
export async function runReadinessEvaluation(value: unknown): Promise<ReadinessReport> {
  const corpus = parseReadinessCorpus(value);
  const cases: ReadinessCaseResult[] = [];
  for (const [index, c] of corpus.cases.entries()) cases.push(await replay(c, index));
  const matchedCases = cases.filter((c) => c.policyTestcaseStatus === 'matched').length;
  const approved = cases.filter((c) => c.workflowApproved).length;
  return {
    version: 1,
    profile: corpus.profile,
    evidence: 'offline-synthetic-mocked-provider',
    policyFloor: {
      requiredMatchRate: 1,
      status: matchedCases === cases.length ? 'passed' : 'failed',
      matchedCases,
      totalCases: cases.length,
    },
    reviewedWorkflows: { approved, nonapproved: cases.length - approved },
    publication: {
      dryRun: true,
      actualWrites: 0,
      approvePlans: cases.filter((c) => c.actual.reviewEvent === 'APPROVE').length,
    },
    modelQuality: { status: 'not_measured', precision: null, recall: null },
    cases,
  };
}
export async function evaluateReadinessCorpus(
  path: string,
): Promise<ReadinessReport & { readonly corpusSha256: string }> {
  const loaded = await loadReadinessCorpus(path);
  return { ...(await runReadinessEvaluation(loaded.corpus)), corpusSha256: loaded.sha256 };
}
