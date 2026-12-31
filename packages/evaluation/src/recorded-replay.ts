import {
  compareCodepoints,
  computeAgentDecision,
  deriveWorkflowState,
  EVIDENCE_RANK,
  type FindingLifecycle,
  FindingLifecycleSchema,
  SEVERITY_RANK,
  mapWorkflowStateToCheck,
  PolicyDocumentSchema,
  ReviewEventPolicySchema,
  ReviewFailureModeSchema,
  SpecialistResultDecisionSchema,
} from '@ctr/core';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationOutcome,
  type EvaluationConfiguration,
} from '@ctr/db';
import {
  PLANNED_PUBLICATION_DETAILS,
  buildRunId,
  parsePublicationOutputs,
  type DryRunPayload,
  type MockReviewResult,
} from '@ctr/review';
import type { LoadedEvaluationCorpus } from './corpus.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from './scoring.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

/** Synthetic evidence supplied by a trusted caller, not an execution request. */
export interface RecordedEvaluationOutput {
  readonly caseId: string;
  readonly caseDigest: string;
  readonly headDigest: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly result: MockReviewResult;
  readonly publication: DryRunPayload;
  readonly elapsedMs: number;
}

function invalid(): never {
  throw new Error('Recorded evaluation invalid input');
}

function couldShareSignalTime(first: string, second: string): boolean {
  // An explicit time is reused. Otherwise each transition calls new Date().toISOString().
  return (
    first === second || (new Date(first).toJSON() === first && new Date(second).toJSON() === second)
  );
}

function checkLifecycles(
  { findings, lifecycles, workflowState }: MockReviewResult,
  planned: DryRunPayload['lifecycleEvents'],
): string[] {
  const histories = FindingLifecycleSchema.array().safeParse(lifecycles);
  if (!histories.success || !Array.isArray(planned)) invalid();
  // The pipeline starts one lifecycle using the first occurrence of each ID.
  const remaining = new Map<string, MockReviewResult['findings'][number]>();
  for (const finding of findings) {
    if (!remaining.has(finding.id)) remaining.set(finding.id, finding);
  }
  const disputedIds: string[] = [];
  const confirmed = new Map<string, FindingLifecycle>();
  for (const history of histories.data) {
    const finding = remaining.get(history.findingId);
    if (!finding || history.events.some((event) => event.toState === 'published')) invalid();
    remaining.delete(history.findingId);
    // Check the initial assessment only. A later reopen can end at detection.
    const [detection, verification, confirmation] = history.events;
    if (
      detection?.actorType !== 'agent' ||
      detection.actorId !== finding.agentId ||
      detection.reason !== undefined ||
      verification?.toState !== 'verification' ||
      verification.actorType !== 'agent' ||
      verification.actorId !== finding.agentId ||
      verification.reason !== 'Evidence evaluated.' ||
      verification.occurredAt !== detection.occurredAt
    )
      invalid();
    const autoConfirmed = finding.evidenceLevel !== 'model_inferred';
    if (
      autoConfirmed &&
      (confirmation?.toState !== 'confirmed' ||
        confirmation.actorType !== 'agent' ||
        confirmation.actorId !== 'policy' ||
        confirmation.reason !== 'Evidence-backed finding.' ||
        confirmation.occurredAt !== detection.occurredAt)
    )
      invalid();
    // Vote disputes precede feedback, which can also move a finding through disputed.
    const dispute = history.events[autoConfirmed ? 3 : 2];
    if (
      dispute?.toState === 'disputed' &&
      dispute.actorType === 'agent' &&
      dispute.actorId === 'verifier' &&
      dispute.reason === 'Model votes disagree.' &&
      dispute.occurredAt === detection.occurredAt
    )
      disputedIds.push(history.findingId);
    if (history.state === 'confirmed') confirmed.set(history.findingId, history);
  }
  if (remaining.size || planned.length !== confirmed.size) invalid();

  // Validate each planned event as the next step of its recorded history.
  for (const event of planned) {
    const history = confirmed.get(event.findingId);
    if (
      !history ||
      event.epoch !== history.epoch ||
      event.actorType !== PLANNED_PUBLICATION_DETAILS.actorType ||
      event.actorId !== PLANNED_PUBLICATION_DETAILS.actorId ||
      event.reason !== PLANNED_PUBLICATION_DETAILS.reason
    )
      invalid();
    if (
      !FindingLifecycleSchema.safeParse({
        ...history,
        state: 'published',
        events: [...history.events, event],
      }).success
    )
      invalid();
    confirmed.delete(event.findingId);
  }

  if (workflowState.state === 'changes_requested') return disputedIds;

  // Dismissal and rejection use two transitions from a single signal.
  for (const { events } of histories.data) {
    for (const [index, event] of events.entries()) {
      if (event.toState !== 'disputed') continue;
      const next = events[index + 1];
      if (
        event.fromState === 'verification' ||
        next?.toState !== 'rejected' ||
        next.actorType !== event.actorType ||
        next.actorId !== event.actorId ||
        next.reason !== event.reason ||
        !couldShareSignalTime(event.occurredAt, next.occurredAt)
      )
        invalid();
    }
  }
  return disputedIds;
}

function checkVotes({ decision, findings }: MockReviewResult): void {
  const { voteSummary, voteSummaries } = decision;
  const correctTotal = ({ agree, disagree, abstain, total }: typeof voteSummary) =>
    Number.isSafeInteger(total) && total === agree + disagree + abstain;
  if (!correctTotal(voteSummary)) invalid();

  // Core includes unknown IDs only in the global counts, so a remainder is valid.
  const remaining = { ...voteSummary };
  const eligible = new Set(findings.map(({ id }) => id));
  for (const votes of voteSummaries) {
    if (!eligible.delete(votes.findingId) || !correctTotal(votes)) invalid();
    for (const kind of ['agree', 'disagree', 'abstain'] as const) {
      remaining[kind] -= votes[kind];
      if (remaining[kind] < 0) invalid();
    }
  }
}

function matchingReasons(recorded: readonly string[], expected: readonly string[]): boolean {
  return (
    Array.isArray(recorded) &&
    recorded.length === expected.length &&
    expected.every((reason, index) => recorded[index] === reason)
  );
}

function checkEvaluations(
  { findings, decision, policy }: MockReviewResult,
  disputedIds: readonly string[],
): void {
  // Core chooses the strongest occurrence per fingerprint under the resolved policy.
  const { findingEvaluations, reasons, mandatoryTools, voteSummaries } = computeAgentDecision({
    findings,
    policy: policy.values,
    mandatoryTools: decision.mandatoryTools,
    // The pipeline disputes original IDs once each. Let core remap those IDs
    // by fingerprint just as it did for the recorded votes.
    votes: disputedIds.map((findingId) => ({ findingId, agentId: 'verifier', vote: 'disagree' })),
  });
  const disputed = new Set(voteSummaries.map(({ findingId }) => findingId));
  for (const { findingId, disagree } of decision.voteSummaries) {
    if (disagree > 0 && !disputed.has(findingId)) invalid();
  }
  // Match core's stable ordering even when a tool name occurs more than once.
  const tools = decision.mandatoryTools.toSorted((a, b) => compareCodepoints(a.tool, b.tool));
  for (const [index, tool] of tools.entries()) {
    const expected = mandatoryTools[index]!;
    if (
      tool.satisfied !== expected.satisfied ||
      tool.blocking !== expected.blocking ||
      tool.reason !== expected.reason
    )
      invalid();
  }
  const recorded = decision.evaluations.toSorted((a, b) =>
    compareCodepoints(a.findingId, b.findingId),
  );
  if (
    !matchingReasons(decision.reasons, reasons) ||
    recorded.length !== findingEvaluations.length ||
    findingEvaluations.some(
      ({ findingId, blocking, reason }, index) =>
        recorded[index]!.findingId !== findingId ||
        recorded[index]!.blocking !== blocking ||
        recorded[index]!.reason !== reason,
    )
  )
    invalid();
}

const replayPolicy = PolicyDocumentSchema.pick({
  mandatoryAgents: true,
  maxInlineComments: true,
  minimumEvidenceLevel: true,
  minimumSeverity: true,
  minimumConfidence: true,
});

function checkPublication(result: MockReviewResult, publication: DryRunPayload): void {
  const policy = replayPolicy.parse(result.policy.values);
  const published = replayPolicy.parse(publication.policy.values);
  const eventPolicy = ReviewEventPolicySchema.parse(result.reviewEventPolicy);
  if (
    policy.mandatoryAgents.length !== published.mandatoryAgents.length ||
    policy.mandatoryAgents.some((id, i) => id !== published.mandatoryAgents[i]) ||
    policy.maxInlineComments !== published.maxInlineComments ||
    policy.minimumEvidenceLevel !== published.minimumEvidenceLevel ||
    policy.minimumSeverity !== published.minimumSeverity ||
    policy.minimumConfidence !== published.minimumConfidence ||
    (publication.reviewEventPolicy === 'state_driven' && eventPolicy !== 'state_driven')
  )
    invalid();

  const previews = publication.perAgentCheckPreviews;
  if (previews !== undefined) {
    if (!Array.isArray(previews)) invalid();
    const completed = new Set(
      result.workflowState.specialistResults
        .filter(({ status }) => status === 'completed')
        .map(({ agentId }) => agentId),
    );
    for (const preview of previews) {
      if (
        preview.headSha !== result.headSha ||
        preview.executionStatus !== 'completed' ||
        !completed.delete(preview.agentId)
      )
        invalid();
    }
    if (completed.size) invalid();
  }
  checkNoiseBudget(result, publication);
}

function checkNoiseBudget(result: MockReviewResult, publication: DryRunPayload): void {
  const policy = result.policy.values;
  const resultAssessment = result.instructionAssessment;
  const publicationAssessment = publication.instructionAssessment;
  if ((resultAssessment === undefined) !== (publicationAssessment === undefined)) invalid();
  const excluded = new Set<string>();
  if (resultAssessment !== undefined && publicationAssessment !== undefined) {
    const assessment = resultAssessment;
    if (
      assessment.producer !== 'custom-instruction-assessment' ||
      assessment.sourceKind !== 'mock_input' ||
      assessment.file !== 'custom-instructions' ||
      assessment.version !== 'ctr-custom-instruction/v1' ||
      assessment.headSha !== result.headSha ||
      !Array.isArray(assessment.findingIds) ||
      publicationAssessment.producer !== assessment.producer ||
      publicationAssessment.sourceKind !== assessment.sourceKind ||
      publicationAssessment.file !== assessment.file ||
      publicationAssessment.version !== assessment.version ||
      publicationAssessment.headSha !== assessment.headSha ||
      !Array.isArray(publicationAssessment.findingIds) ||
      assessment.findingIds.length !== publicationAssessment.findingIds.length ||
      assessment.findingIds.some((id, index) => id !== publicationAssessment.findingIds[index])
    )
      invalid();

    const occurrences = new Map<string, number>();
    for (const finding of result.findings) {
      occurrences.set(finding.id, (occurrences.get(finding.id) ?? 0) + 1);
    }
    const assessed = new Map<string, number>();
    for (const id of assessment.findingIds) {
      const count = (assessed.get(id) ?? 0) + 1;
      if (count > (occurrences.get(id) ?? 0)) invalid();
      assessed.set(id, count);
      excluded.add(id);
    }
  }

  const { total, inline, summaryOnly } = publication.summary.findings;
  const { evaluated, maxInlineComments, inlineFindingIds, summaryFindingIds } =
    publication.noiseBudget;
  if (
    evaluated !== total ||
    maxInlineComments !== policy.maxInlineComments ||
    inline > maxInlineComments ||
    inline + summaryOnly !== total ||
    !Array.isArray(inlineFindingIds) ||
    inlineFindingIds.length !== inline ||
    !Array.isArray(summaryFindingIds) ||
    summaryFindingIds.length !== summaryOnly
  )
    invalid();

  // The publisher partitions occurrences, even when findings share an ID.
  const counts = new Map<string, number>();
  const eligible = new Map<string, number>();
  const location = (id: string, file: string, line: number) => JSON.stringify([id, file, line]);
  for (const finding of result.findings) {
    const { id, file, line, evidenceLevel, severity, confidence } = finding;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (
      line === undefined ||
      excluded.has(id) ||
      EVIDENCE_RANK[evidenceLevel] < EVIDENCE_RANK[policy.minimumEvidenceLevel] ||
      SEVERITY_RANK[severity] < SEVERITY_RANK[policy.minimumSeverity] ||
      confidence < policy.minimumConfidence
    )
      continue;
    const key = location(id, file, line);
    eligible.set(key, (eligible.get(key) ?? 0) + 1);
  }
  for (const [index, comment] of publication.review.comments.entries()) {
    const key = location(inlineFindingIds[index]!, comment.path, comment.line);
    const count = eligible.get(key);
    if (!count) invalid();
    eligible.set(key, count - 1);
  }
  for (const id of [...inlineFindingIds, ...summaryFindingIds]) {
    const count = counts.get(id);
    if (!count) invalid();
    counts.set(id, count - 1);
  }
}

export function replayRecordedEvaluation(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedEvaluationConfiguration,
  records: readonly RecordedEvaluationOutput[],
): { readonly results: readonly EvaluationCaseResult[]; readonly outcome: EvaluationOutcome } {
  const reference = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
  const keys = [
    'mode',
    'agent',
    'agentVersion',
    'preset',
    'presetVersion',
    'model',
    'modelVersion',
    'perCaseTimeoutMs',
    'totalTimeoutMs',
  ];
  // Hashing first also rejects non-JSON values, accessors and oversized documents.
  const configurationDigest = evaluationDocumentDigest(configuration);
  const corpusDigest = evaluationDocumentDigest(corpus.provenance);
  if (
    configuration.mode !== 'recorded-reference-v1' ||
    Object.keys(configuration).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(configuration, key)) ||
    ![
      configuration.agent,
      configuration.agentVersion,
      configuration.preset,
      configuration.presetVersion,
      configuration.model,
      configuration.modelVersion,
    ].every((value) => typeof value === 'string' && reference.test(value)) ||
    !Number.isSafeInteger(configuration.perCaseTimeoutMs) ||
    configuration.perCaseTimeoutMs < 1 ||
    configuration.perCaseTimeoutMs > 10000 ||
    !Number.isSafeInteger(configuration.totalTimeoutMs) ||
    configuration.totalTimeoutMs < 1 ||
    configuration.totalTimeoutMs > 60000 ||
    corpus.id !== corpus.provenance.id ||
    corpus.revision !== corpus.provenance.revision ||
    corpus.provenance.format !== 'companion-v1+exact-matchers/v1' ||
    !Array.isArray(corpus.cases) ||
    !Array.isArray(corpus.provenance.cases) ||
    corpus.cases.length < 1 ||
    corpus.cases.length > 32 ||
    corpus.cases.length !== corpus.provenance.cases.length ||
    !Array.isArray(records) ||
    records.length !== corpus.cases.length
  )
    invalid();
  const pins = new Map(corpus.provenance.cases.map((item) => [item.id, item]));
  const byId = new Map<string, RecordedEvaluationOutput>();
  if (pins.size !== corpus.cases.length) invalid();
  for (let index = 0; index < records.length; index++) {
    // Capture wrapper fields once so binding, scoring and validation see the same evidence.
    const record: RecordedEvaluationOutput = { ...records[index]! };
    if (
      !pins.has(record.caseId) ||
      byId.has(record.caseId) ||
      record.corpusDigest !== corpusDigest ||
      record.configurationDigest !== configurationDigest
    )
      invalid();
    byId.set(record.caseId, record);
  }
  const seen = new Set<string>();
  for (const item of corpus.cases) {
    const pin = pins.get(item.id);
    const record = byId.get(item.id);
    if (
      seen.has(item.id) ||
      !pin ||
      !record ||
      pin.caseDigest !== item.caseDigest ||
      pin.baseDigest !== item.baseDigest ||
      pin.headDigest !== item.headDigest ||
      pin.diffDigest !== item.diffDigest ||
      pin.expectedFindings !== item.expected.length ||
      record.caseDigest !== item.caseDigest ||
      record.headDigest !== item.headDigest
    )
      invalid();
    seen.add(item.id);
  }
  const results = corpus.cases.map((item) => {
    const input = byId.get(item.id)!;
    const evidence = { result: input.result, publication: input.publication };
    // Reject accessors and non-JSON data before cloning. Both scoring and replay
    // must see indexed array contents, independent of inherited methods.
    evaluationDocumentDigest(evidence);
    const record = { ...input, ...structuredClone(evidence) };
    const { result } = record;
    if (
      typeof result.tenantId !== 'string' ||
      result.tenantId.length === 0 ||
      result.runId !== buildRunId(result) ||
      ('reconciliation' in result &&
        (typeof result.reconciliation !== 'object' ||
          result.reconciliation === null ||
          !('currentHeadSha' in result.reconciliation) ||
          result.reconciliation.currentHeadSha !== result.headSha))
    )
      invalid();
    const score = scoreEvaluationCase(item, result, record.publication, record.elapsedMs);
    const publication = parsePublicationOutputs(record.publication);

    const { decision, workflowState, policy } = record.result;
    const specialists = workflowState.specialistResults;
    if (!Array.isArray(specialists) || !Array.isArray(decision.mandatoryTools)) invalid();

    checkPublication(record.result, record.publication);
    checkVotes(result);
    const disputedIds = checkLifecycles(result, record.publication.lifecycleEvents);
    checkEvaluations(result, disputedIds);
    // Reuse the mock pipeline's precedence for required work, blockers and dissent.
    const expected = deriveWorkflowState({
      decision: { ...decision, findingEvaluations: decision.evaluations },
      specialists,
      requiredSpecialists: policy.values.mandatoryAgents,
    });
    if (
      workflowState.state !== expected.state ||
      !matchingReasons(workflowState.reasons, expected.reasons) ||
      workflowState.requiresHuman !== expected.requiresHuman ||
      record.publication.summary.requiresHuman !== expected.requiresHuman ||
      record.publication.summary.decisionOutcome !== decision.outcome
    )
      invalid();

    const byAgent = new Map(expected.specialistResults.map((value) => [value.agentId, value]));
    for (const value of specialists) {
      const specialist = SpecialistResultDecisionSchema.parse(value);
      const derived = byAgent.get(specialist.agentId);
      if (
        !derived ||
        specialist.satisfied !== derived.satisfied ||
        specialist.blocking !== derived.blocking ||
        specialist.reason !== derived.reason
      )
        invalid();
    }

    const mapping = mapWorkflowStateToCheck({
      state: expected.state,
      failureMode: ReviewFailureModeSchema.parse(record.result.failureMode),
      mandatoryAgentAffected: false,
    });
    for (const copy of [record.publication, record.publication.summary]) {
      if (
        copy.failureMode !== mapping.requestedFailureMode ||
        copy.effectiveFailureMode !== mapping.effectiveFailureMode
      )
        invalid();
    }
    const event =
      publication.reviewEventPolicy === 'comment_only' ? 'COMMENT' : mapping.reviewEvent;
    if (publication.review.event !== event) invalid();
    return score;
  });
  // The store recomputes metrics in case ID order and compares fractional sums exactly.
  const ordered = results.toSorted((a, b) => compareCodepoints(a.caseId, b.caseId));
  return { results, outcome: { status: 'completed', metrics: aggregateEvaluationScores(ordered) } };
}
