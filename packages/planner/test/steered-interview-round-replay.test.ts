import { describe, expect, it } from 'vitest';
import {
  projectAnswerSteering,
  type AnswerSteeringProjection,
  type AnswerSteeringRecord,
  type SteeringRule,
} from '../src/answer-steering-record.js';
import {
  composeInterviewRound,
  type ComposedInterviewRound,
  type OptionLabel,
  type RoundOption,
  type RoundQuestion,
} from '../src/compose-interview-round.js';
import { parsePlannerCommand } from '../src/contract.js';
import {
  createPlanningInterviewModel,
  type PlanningInterviewModel,
  type PlanningInterviewScope,
  type PlanningSession,
  type SpecialistEngagement,
} from '../src/planning-interview.js';
import {
  composeSteeredInterviewRound,
  type SelectedQuestionTrigger,
  type SteeredQuestionCandidate,
  type SteeredRoundSelection,
} from '../src/steered-round-selection.js';

interface QuestionProvenance {
  readonly questionNumber: number;
  readonly specialistId: string;
  readonly candidateId: string;
  readonly triggerRoundNumber: number;
  readonly triggerQuestionNumber: number;
  readonly answerRef: string;
}

interface RecordedSteeredRound {
  readonly roundNumber: number;
  readonly round: ComposedInterviewRound;
  readonly steeringRecords: readonly AnswerSteeringRecord[];
  readonly newlyEngaged: readonly SpecialistEngagement[];
  readonly triggers: readonly SelectedQuestionTrigger[];
  readonly questionAnswerRefs: Readonly<Record<number, QuestionProvenance>>;
}

interface InterviewReplayTracker {
  readonly scope: PlanningInterviewScope;
  optionMap: Readonly<Record<number, Readonly<Record<string, RoundOption>>>>;
  questionAnswerRefs: Readonly<Record<number, QuestionProvenance>>;
  rounds: readonly RecordedSteeredRound[];
}

interface SteeredRoundTransitionResult {
  readonly session: PlanningSession;
  readonly projection: AnswerSteeringProjection;
  readonly selection: SteeredRoundSelection;
  readonly recorded: RecordedSteeredRound;
  readonly optionMap: Readonly<Record<number, Readonly<Record<string, RoundOption>>>>;
  readonly questionAnswerRefs: Readonly<Record<number, QuestionProvenance>>;
}

interface QuestionSpec {
  readonly number: number;
  readonly specialistId: string;
  readonly prompt: string;
  readonly whyItMatters: string;
  readonly keys?: readonly [string, string, string, string];
  readonly recommended: readonly [string, string];
  readonly standardPractice: readonly [string, string];
  readonly caution: readonly [string, string];
  readonly notSureReason: string;
}

function makeQuestion(spec: QuestionSpec): RoundQuestion {
  const keys = spec.keys ?? (['A', 'B', 'C', 'D'] as const);
  return {
    number: spec.number,
    specialistId: spec.specialistId,
    prompt: spec.prompt,
    whyItMatters: spec.whyItMatters,
    options: [
      {
        key: keys[0],
        label: 'Recommended',
        text: spec.recommended[0],
        reason: spec.recommended[1],
      },
      {
        key: keys[1],
        label: 'Standard practice',
        text: spec.standardPractice[0],
        reason: spec.standardPractice[1],
      },
      {
        key: keys[2],
        label: 'Caution',
        text: spec.caution[0],
        reason: spec.caution[1],
      },
      {
        key: keys[3],
        label: 'Not sure',
        text: 'Not sure',
        reason: spec.notSureReason,
      },
    ],
  };
}

/**
 * Test-only transition that validates session state, round limit, steering projection,
 * candidate selection, and round composition before applying any engagements or opening
 * questions. Preserves per-question trigger answer references and the option map across rounds.
 */
function applySteeredInterviewRound(
  model: PlanningInterviewModel,
  tracker: InterviewReplayTracker,
  rules: readonly SteeringRule[],
  candidates: readonly SteeredQuestionCandidate[],
  selectedCandidateIds: readonly string[],
): SteeredRoundTransitionResult {
  const currentSession = model.getSession(tracker.scope);
  if (!currentSession || currentSession.status !== 'interviewing') {
    throw new Error('Expected an active interview session');
  }
  if (currentSession.rounds.length >= currentSession.roundLimit) {
    throw new Error('Interview round limit reached');
  }

  const projection = projectAnswerSteering(currentSession, rules);
  const selection = composeSteeredInterviewRound(
    currentSession,
    rules,
    candidates,
    selectedCandidateIds,
  );

  const alreadyEngaged = new Set(
    currentSession.engagements.map(({ specialistId }) => specialistId),
  );
  const projectedSpecialists = new Set(alreadyEngaged);
  const newlyEngaged: SpecialistEngagement[] = [];
  for (const engagement of projection.engagements) {
    if (alreadyEngaged.has(engagement.specialistId)) continue;
    if (
      engagement.specialistId.trim().length === 0 ||
      engagement.reason.trim().length === 0 ||
      projectedSpecialists.has(engagement.specialistId)
    ) {
      throw new Error('Invalid projected specialist engagement');
    }
    projectedSpecialists.add(engagement.specialistId);
    newlyEngaged.push(Object.freeze({ ...engagement }));
  }

  const existingNumbers = new Set(
    currentSession.rounds.flatMap((round) => round.questions.map(({ number }) => number)),
  );
  const proposedNumbers = new Set<number>();
  for (const question of selection.round.questions) {
    if (!Number.isSafeInteger(question.number) || question.number <= 0) {
      throw new Error('Expected a positive safe integer');
    }
    if (question.prompt.trim().length === 0) {
      throw new Error('Expected a nonblank string');
    }
    if (!projectedSpecialists.has(question.specialistId)) {
      throw new Error('Question specialist is not engaged');
    }
    if (
      existingNumbers.has(question.number) ||
      proposedNumbers.has(question.number) ||
      Object.hasOwn(tracker.optionMap, question.number)
    ) {
      throw new Error('Question number already exists in the session');
    }
    proposedNumbers.add(question.number);
  }

  if (selection.triggers.length !== selection.round.questions.length) {
    throw new Error('Expected one trigger per selected question');
  }

  if (model.getSession(tracker.scope) !== currentSession) {
    throw new Error('Session changed during steered round validation');
  }

  for (const engagement of newlyEngaged) {
    model.engageSpecialist(tracker.scope, engagement);
  }
  const updatedSession = model.openRound(tracker.scope, selection.round.questions);

  const roundQuestionAnswerRefs: Record<number, QuestionProvenance> = {};
  for (let index = 0; index < selection.round.questions.length; index += 1) {
    const question = selection.round.questions[index]!;
    const trigger = selection.triggers[index]!;
    roundQuestionAnswerRefs[question.number] = Object.freeze({
      questionNumber: question.number,
      specialistId: question.specialistId,
      candidateId: trigger.candidateId,
      triggerRoundNumber: trigger.roundNumber,
      triggerQuestionNumber: trigger.questionNumber,
      answerRef: trigger.answerRef,
    });
  }

  const mergedOptionMap: Record<number, Readonly<Record<string, RoundOption>>> = {
    ...tracker.optionMap,
    ...selection.round.optionMap,
  };
  const mergedQuestionAnswerRefs: Record<number, QuestionProvenance> = {
    ...tracker.questionAnswerRefs,
    ...roundQuestionAnswerRefs,
  };

  const recorded: RecordedSteeredRound = Object.freeze({
    roundNumber: updatedSession.rounds.at(-1)!.number,
    round: selection.round,
    steeringRecords: Object.freeze(
      projection.records.map((record) => Object.freeze({ ...record })),
    ),
    newlyEngaged: Object.freeze(newlyEngaged),
    triggers: selection.triggers,
    questionAnswerRefs: Object.freeze(roundQuestionAnswerRefs),
  });

  tracker.optionMap = Object.freeze(mergedOptionMap);
  tracker.questionAnswerRefs = Object.freeze(mergedQuestionAnswerRefs);
  tracker.rounds = Object.freeze([...tracker.rounds, recorded]);

  return Object.freeze({
    session: updatedSession,
    projection,
    selection,
    recorded,
    optionMap: tracker.optionMap,
    questionAnswerRefs: tracker.questionAnswerRefs,
  });
}

function openInitialRound(
  model: PlanningInterviewModel,
  scope: PlanningInterviewScope,
  roundLimit: number,
  initialEngagement: SpecialistEngagement,
  questions: readonly RoundQuestion[],
): { readonly tracker: InterviewReplayTracker; readonly round: ComposedInterviewRound } {
  model.startSession(scope, roundLimit);
  model.engageSpecialist(scope, initialEngagement);
  const composed = composeInterviewRound([initialEngagement.specialistId], questions);
  model.openRound(scope, composed.questions);
  const tracker: InterviewReplayTracker = {
    scope,
    optionMap: composed.optionMap,
    questionAnswerRefs: Object.freeze({}),
    rounds: Object.freeze([]),
  };
  return { tracker, round: composed };
}

function recordChoicesReply(
  model: PlanningInterviewModel,
  tracker: InterviewReplayTracker,
  commandText: string,
): PlanningSession {
  const parsed = parsePlannerCommand(commandText);
  if (parsed.kind !== 'answer_choices') {
    throw new Error(`Expected answer_choices command, received ${parsed.kind}`);
  }
  const resolved = parsed.choices.map((choice) => {
    const option = tracker.optionMap[choice.question]?.[choice.option];
    if (!option) {
      throw new Error(`Unknown option ${choice.question}${choice.option}`);
    }
    return { questionNumber: choice.question, text: option.text };
  });
  let session = model.getSession(tracker.scope)!;
  for (const answer of resolved) {
    session = model.recordAnswer(tracker.scope, answer);
  }
  return session;
}

function expectRenderedRoundFormatting(
  round: ComposedInterviewRound,
  expectedQuestions: readonly RoundQuestion[],
): void {
  expect(round.questions.length).toBeGreaterThanOrEqual(1);
  expect(round.questions.length).toBeLessThanOrEqual(3);
  expect(round.questions).toEqual(
    expectedQuestions.map(({ number, specialistId, prompt }) => ({
      number,
      specialistId,
      prompt,
    })),
  );

  const blocks = round.body.split('\n\n');
  expect(blocks).toHaveLength(expectedQuestions.length + 1);

  const questionSections = blocks.slice(0, expectedQuestions.length);
  const replyLine = blocks.at(-1)!;
  const exampleMatch = /^Reply with choices, for example: (\/answer [^\n]+)$/u.exec(replyLine);
  expect(exampleMatch).not.toBeNull();
  expect(parsePlannerCommand(exampleMatch![1]!)).toEqual({
    kind: 'answer_choices',
    choices: expectedQuestions.map((question) => ({
      question: question.number,
      option: question.options[0]!.key,
    })),
  });

  const requiredLabels: readonly OptionLabel[] = [
    'Recommended',
    'Standard practice',
    'Caution',
    'Not sure',
  ];

  for (let index = 0; index < expectedQuestions.length; index += 1) {
    const expected = expectedQuestions[index]!;
    const section = questionSections[index]!;
    const lines = section.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe(
      `Question ${expected.number} (${expected.specialistId}): ${expected.prompt}`,
    );
    expect(lines[1]).toBe(`Why it matters: ${expected.whyItMatters}`);

    const seenLabels = new Set<OptionLabel>();
    for (let optionIndex = 0; optionIndex < expected.options.length; optionIndex += 1) {
      const option = expected.options[optionIndex]!;
      seenLabels.add(option.label);
      expect(lines[optionIndex + 2]).toBe(
        `- ${expected.number}${option.key}: ${option.text} (${option.label}) - ${option.reason}`,
      );
      expect(round.optionMap[expected.number]?.[option.key]).toEqual(option);
    }
    expect([...seenLabels]).toEqual([...requiredLabels]);

    const notSure = expected.options.find((option) => option.label === 'Not sure');
    expect(notSure).toBeDefined();
    expect(notSure!.text).toBe('Not sure');
    expect(round.optionMap[expected.number]?.[notSure!.key]).toEqual(notSure);

    for (let otherIndex = 0; otherIndex < expectedQuestions.length; otherIndex += 1) {
      if (otherIndex === index) continue;
      const other = expectedQuestions[otherIndex]!;
      if (other.specialistId !== expected.specialistId) {
        expect(section).not.toContain(`(${other.specialistId})`);
      }
      if (other.whyItMatters !== expected.whyItMatters) {
        expect(section).not.toContain(other.whyItMatters);
      }
      for (const otherOption of other.options) {
        if (!expected.options.some((option) => option.reason === otherOption.reason)) {
          expect(section).not.toContain(otherOption.reason);
        }
      }
    }
  }
}

const initialEngagement: SpecialistEngagement = {
  specialistId: 'api-shield',
  reason: 'Initial access boundary review.',
};

const roundOneQuestions: readonly RoundQuestion[] = [
  makeQuestion({
    number: 1,
    specialistId: 'api-shield',
    prompt: 'How should tenant access be scoped?',
    whyItMatters: 'Access boundaries limit cross-tenant exposure.',
    recommended: ['Use role checks', 'Roles keep endpoint policies simple.'],
    standardPractice: ['Use scoped permissions', 'Scopes bound each token grant.'],
    caution: ['Allow shared keys', 'Shared keys blur tenant ownership.'],
    notSureReason: 'Confirm tenant isolation needs before choosing.',
  }),
  makeQuestion({
    number: 2,
    specialistId: 'api-shield',
    prompt: 'How should administrative edits be logged?',
    whyItMatters: 'Audit records support post-incident review.',
    recommended: ['Record every change', 'Complete trails clarify admin edits.'],
    standardPractice: ['Record sign-ins only', 'Sign-in logs track active operators.'],
    caution: ['Skip audit logs', 'Missing logs impede incident triage.'],
    notSureReason: 'Check whether compliance needs change logs.',
  }),
  makeQuestion({
    number: 3,
    specialistId: 'api-shield',
    prompt: 'Which clients call this endpoint?',
    whyItMatters: 'Client diversity shapes compatibility rules.',
    recommended: ['Web app only', 'One client simplifies contract updates.'],
    standardPractice: ['Web and mobile clients', 'Mixed clients require versioned payloads.'],
    caution: ['Unlisted partner scripts', 'Undocumented callers raise breakage risk.'],
    notSureReason: 'Inventory active callers before freezing schemas.',
  }),
];

const candidateQuestions = {
  dataRetention: makeQuestion({
    number: 4,
    specialistId: 'data-guard',
    prompt: 'How long should scoped access records be retained?',
    whyItMatters: 'Retention periods govern storage exposure.',
    recommended: ['Keep for one year', 'One year balances review and minimization.'],
    standardPractice: ['Keep for ninety days', 'Ninety days limits stored footprint.'],
    caution: ['Keep forever', 'Indefinite retention expands breach impact.'],
    notSureReason: 'Clarify data retention obligations with legal.',
  }),
  auditTrail: makeQuestion({
    number: 5,
    specialistId: 'audit-lead',
    prompt: 'Which admin events need tamper-evident logs?',
    whyItMatters: 'Tamper-evident trails protect accountability.',
    recommended: ['Log policy edits', 'Policy edits alter security posture.'],
    standardPractice: ['Log role grants', 'Role grants show privilege escalation.'],
    caution: ['Log failed requests only', 'Failures omit approved privilege edits.'],
    notSureReason: 'Confirm audit trail scope with compliance.',
  }),
  backupWindow: makeQuestion({
    number: 6,
    specialistId: 'ops-guard',
    prompt: 'How should one-year retention archives be verified?',
    whyItMatters: 'Verified archives guarantee recoverability.',
    recommended: ['Test restores monthly', 'Monthly restores catch corrupt backups early.'],
    standardPractice: ['Verify checksums weekly', 'Checksums detect silent bit rot.'],
    caution: ['Skip restore drills', 'Untested archives fail during recovery.'],
    notSureReason: 'Check operational recovery targets with sre.',
  }),
  auditAccessWindow: makeQuestion({
    number: 7,
    specialistId: 'audit-lead',
    prompt: 'Who may export role-grant audit records?',
    whyItMatters: 'Export controls prevent log exfiltration.',
    recommended: ['Restrict to security leads', 'Narrow export lowers leak risk.'],
    standardPractice: ['Allow tenant admins', 'Tenant admins often run routine audits.'],
    caution: ['Allow all engineers', 'Broad export access weakens log privacy.'],
    notSureReason: 'Confirm audit export governance with security.',
  }),
  incidentAlerting: makeQuestion({
    number: 4,
    specialistId: 'sec-ops',
    prompt: 'How should missing audit logs be mitigated?',
    whyItMatters: 'Compensating alerts detect silent admin changes.',
    recommended: ['Alert on admin writes', 'Real-time alerts catch unexpected edits.'],
    standardPractice: ['Sample daily diffs', 'Daily diffs reveal config drift.'],
    caution: ['Rely on manual checks', 'Manual checks delay breach detection.'],
    notSureReason: 'Assess incident response alert thresholds.',
  }),
  clientCompat: makeQuestion({
    number: 5,
    specialistId: 'compat-guard',
    prompt: 'How should mobile and web payloads evolve?',
    whyItMatters: 'Old mobile builds lag behind server releases.',
    recommended: ['Add fields only', 'Additive changes keep older apps working.'],
    standardPractice: ['Version endpoint routes', 'Versioned routes isolate breaking formats.'],
    caution: ['Rename fields in place', 'In-place renames break installed apps.'],
    notSureReason: 'Check active mobile build versions first.',
  }),
  releaseRollout: makeQuestion({
    number: 6,
    specialistId: 'release-guard',
    prompt: 'How should additive payload changes roll out?',
    whyItMatters: 'Phased rollouts contain client parsing regressions.',
    recommended: ['Canary ten percent first', 'Canaries surface mobile crashes safely.'],
    standardPractice: ['Roll out by region', 'Regional rollouts limit blast radius.'],
    caution: ['Switch all traffic at once', 'Global flips amplify parsing defects.'],
    notSureReason: 'Confirm rollout guardrails with release owners.',
  }),
  dataEncryption: makeQuestion({
    number: 6,
    specialistId: 'data-guard',
    prompt: 'Should scoped grant records use tenant keys?',
    whyItMatters: 'Tenant keys enable isolated cryptographic erasure.',
    recommended: ['Use per-tenant keys', 'Per-tenant keys isolate revocation scope.'],
    standardPractice: ['Use shared service key', 'Shared keys simplify rotation workflows.'],
    caution: ['Store metadata unencrypted', 'Plaintext metadata leaks access patterns.'],
    notSureReason: 'Confirm key management requirements for tenants.',
  }),
  dataExport: makeQuestion({
    number: 7,
    specialistId: 'data-guard',
    prompt: 'How should tenant data exports be delivered?',
    whyItMatters: 'Controlled delivery prevents leaked snapshots.',
    recommended: ['Use signed short-lived links', 'Short links limit credential exposure.'],
    standardPractice: ['Deliver to tenant storage', 'Direct buckets keep data local.'],
    caution: ['Attach files to emails', 'Email attachments lack expiry controls.'],
    notSureReason: 'Clarify tenant export delivery expectations.',
  }),
  unrelatedApiFollowup: makeQuestion({
    number: 8,
    specialistId: 'api-shield',
    prompt: 'Should rate limits vary by route?',
    whyItMatters: 'Per-route quotas prevent noisy neighbors.',
    recommended: ['Set route budgets', 'Route budgets shield critical endpoints.'],
    standardPractice: ['Use one tenant budget', 'One budget keeps billing predictable.'],
    caution: ['Disable rate limits', 'Unlimited traffic risks service exhaustion.'],
    notSureReason: 'Measure peak tenant request volumes first.',
  }),
} as const;

const syntheticRules: readonly SteeringRule[] = [
  // Branch A Round 1 -> Round 2
  {
    questionNumber: 1,
    answerText: 'Use scoped permissions',
    answerRef: 'r1-q1-scoped-permissions',
    specialistId: 'data-guard',
    reason: 'Scoped permission grants require data retention review.',
    nextQuestionCandidates: ['data-retention', 'data-encryption', 'data-export'],
  },
  {
    questionNumber: 2,
    answerText: 'Record every change',
    answerRef: 'r1-q2-record-every-change',
    specialistId: 'audit-lead',
    reason: 'Full admin change logs require audit trail design.',
    nextQuestionCandidates: ['audit-trail'],
  },
  // Branch A Round 2 -> Round 3
  {
    questionNumber: 4,
    answerText: 'Keep for one year',
    answerRef: 'r2-q4-keep-one-year',
    specialistId: 'ops-guard',
    reason: 'One-year retention requires archive restore verification.',
    nextQuestionCandidates: ['backup-window'],
  },
  {
    questionNumber: 5,
    answerText: 'Log role grants',
    answerRef: 'r2-q5-log-role-grants',
    specialistId: 'audit-lead',
    reason: 'Role-grant trails require export governance.',
    nextQuestionCandidates: ['audit-access-window'],
  },
  // Branch B Round 1 -> Round 2
  {
    questionNumber: 2,
    answerText: 'Skip audit logs',
    answerRef: 'r1-q2-skip-audit-logs',
    specialistId: 'sec-ops',
    reason: 'Skipping audit logs requires compensating security alerts.',
    nextQuestionCandidates: ['incident-alerting'],
  },
  {
    questionNumber: 3,
    answerText: 'Web and mobile clients',
    answerRef: 'r1-q3-web-and-mobile',
    specialistId: 'compat-guard',
    reason: 'Mixed web and mobile clients require payload compatibility.',
    nextQuestionCandidates: ['client-compat'],
  },
  // Branch B Round 2 -> Round 3
  {
    questionNumber: 5,
    answerText: 'Add fields only',
    answerRef: 'r2-q5-add-fields-only',
    specialistId: 'release-guard',
    reason: 'Additive mobile rollouts require staged release checks.',
    nextQuestionCandidates: ['release-rollout'],
  },
];

const syntheticCatalog: readonly SteeredQuestionCandidate[] = [
  { id: 'data-retention', question: candidateQuestions.dataRetention },
  { id: 'audit-trail', question: candidateQuestions.auditTrail },
  { id: 'backup-window', question: candidateQuestions.backupWindow },
  { id: 'audit-access-window', question: candidateQuestions.auditAccessWindow },
  { id: 'incident-alerting', question: candidateQuestions.incidentAlerting },
  { id: 'client-compat', question: candidateQuestions.clientCompat },
  { id: 'release-rollout', question: candidateQuestions.releaseRollout },
  { id: 'data-encryption', question: candidateQuestions.dataEncryption },
  { id: 'data-export', question: candidateQuestions.dataExport },
  { id: 'unrelated-api-followup', question: candidateQuestions.unrelatedApiFollowup },
];

describe('steered interview round replay', () => {
  it('replays a complete three-round interview while preserving answer references, option maps, and specialist formatting', () => {
    const model = createPlanningInterviewModel();
    const scope: PlanningInterviewScope = {
      tenantId: 'tenant-alpha',
      repositoryId: 'payments-api',
      sessionKey: 'session-multiround',
    };

    const { tracker, round: roundOne } = openInitialRound(
      model,
      scope,
      3,
      initialEngagement,
      roundOneQuestions,
    );
    expectRenderedRoundFormatting(roundOne, roundOneQuestions);

    // Round 1 replies: Q1 -> B (data-guard), Q2 -> A (audit-lead), Q3 -> D (Not sure, no rule)
    recordChoicesReply(model, tracker, '/answer 1B 2A 3D');
    expect(model.getSession(scope)?.answers).toEqual([
      { questionNumber: 1, text: 'Use scoped permissions' },
      { questionNumber: 2, text: 'Record every change' },
      { questionNumber: 3, text: 'Not sure' },
    ]);

    // Transition to Round 2
    const roundTwo = applySteeredInterviewRound(model, tracker, syntheticRules, syntheticCatalog, [
      'data-retention',
      'audit-trail',
    ]);
    expect(roundTwo.recorded.roundNumber).toBe(2);
    expect(roundTwo.recorded.newlyEngaged).toEqual([
      {
        specialistId: 'data-guard',
        reason: 'Scoped permission grants require data retention review.',
      },
      {
        specialistId: 'audit-lead',
        reason: 'Full admin change logs require audit trail design.',
      },
    ]);
    expect(roundTwo.session.engagements).toEqual([
      initialEngagement,
      {
        specialistId: 'data-guard',
        reason: 'Scoped permission grants require data retention review.',
      },
      {
        specialistId: 'audit-lead',
        reason: 'Full admin change logs require audit trail design.',
      },
    ]);
    expect(roundTwo.questionAnswerRefs).toEqual({
      4: {
        questionNumber: 4,
        specialistId: 'data-guard',
        candidateId: 'data-retention',
        triggerRoundNumber: 1,
        triggerQuestionNumber: 1,
        answerRef: 'r1-q1-scoped-permissions',
      },
      5: {
        questionNumber: 5,
        specialistId: 'audit-lead',
        candidateId: 'audit-trail',
        triggerRoundNumber: 1,
        triggerQuestionNumber: 2,
        answerRef: 'r1-q2-record-every-change',
      },
    });
    expectRenderedRoundFormatting(roundTwo.selection.round, [
      candidateQuestions.dataRetention,
      candidateQuestions.auditTrail,
    ]);
    expect(roundTwo.selection.round.body).not.toContain('Use scoped permissions');
    expect(roundTwo.selection.round.body).not.toContain('Record every change');
    // Option map preserves Round 1 entries alongside Round 2 entries
    expect(roundTwo.optionMap[1]?.B?.text).toBe('Use scoped permissions');
    expect(roundTwo.optionMap[3]?.D?.text).toBe('Not sure');
    expect(roundTwo.optionMap[4]?.A?.text).toBe('Keep for one year');
    expect(roundTwo.optionMap[5]?.B?.text).toBe('Log role grants');

    // Round 2 replies resolved through preserved optionMap: Q4 -> A (ops-guard), Q5 -> B (already engaged audit-lead)
    recordChoicesReply(model, tracker, '/answer 4A 5B');
    expect(model.getSession(scope)?.answers).toEqual([
      { questionNumber: 1, text: 'Use scoped permissions' },
      { questionNumber: 2, text: 'Record every change' },
      { questionNumber: 3, text: 'Not sure' },
      { questionNumber: 4, text: 'Keep for one year' },
      { questionNumber: 5, text: 'Log role grants' },
    ]);

    // Transition to Round 3
    const roundThree = applySteeredInterviewRound(
      model,
      tracker,
      syntheticRules,
      syntheticCatalog,
      ['backup-window', 'audit-access-window'],
    );
    expect(roundThree.recorded.roundNumber).toBe(3);
    // audit-lead is already engaged, so only ops-guard is newly engaged
    expect(roundThree.recorded.newlyEngaged).toEqual([
      {
        specialistId: 'ops-guard',
        reason: 'One-year retention requires archive restore verification.',
      },
    ]);
    expect(roundThree.projection.records).toEqual([
      {
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'r1-q1-scoped-permissions',
        specialistId: 'data-guard',
        newlyEngaged: false,
        nextQuestionCandidates: ['data-retention', 'data-encryption', 'data-export'],
      },
      {
        roundNumber: 1,
        questionNumber: 2,
        answerRef: 'r1-q2-record-every-change',
        specialistId: 'audit-lead',
        newlyEngaged: false,
        nextQuestionCandidates: ['audit-trail'],
      },
      {
        roundNumber: 2,
        questionNumber: 4,
        answerRef: 'r2-q4-keep-one-year',
        specialistId: 'ops-guard',
        newlyEngaged: true,
        nextQuestionCandidates: ['backup-window'],
      },
      {
        roundNumber: 2,
        questionNumber: 5,
        answerRef: 'r2-q5-log-role-grants',
        specialistId: 'audit-lead',
        newlyEngaged: false,
        nextQuestionCandidates: ['audit-access-window'],
      },
    ]);
    // Per-question answer references preserve Round 2 and Round 3 provenance together
    expect(roundThree.questionAnswerRefs).toEqual({
      4: {
        questionNumber: 4,
        specialistId: 'data-guard',
        candidateId: 'data-retention',
        triggerRoundNumber: 1,
        triggerQuestionNumber: 1,
        answerRef: 'r1-q1-scoped-permissions',
      },
      5: {
        questionNumber: 5,
        specialistId: 'audit-lead',
        candidateId: 'audit-trail',
        triggerRoundNumber: 1,
        triggerQuestionNumber: 2,
        answerRef: 'r1-q2-record-every-change',
      },
      6: {
        questionNumber: 6,
        specialistId: 'ops-guard',
        candidateId: 'backup-window',
        triggerRoundNumber: 2,
        triggerQuestionNumber: 4,
        answerRef: 'r2-q4-keep-one-year',
      },
      7: {
        questionNumber: 7,
        specialistId: 'audit-lead',
        candidateId: 'audit-access-window',
        triggerRoundNumber: 2,
        triggerQuestionNumber: 5,
        answerRef: 'r2-q5-log-role-grants',
      },
    });
    expectRenderedRoundFormatting(roundThree.selection.round, [
      candidateQuestions.backupWindow,
      candidateQuestions.auditAccessWindow,
    ]);
    expect(roundThree.selection.round.body).not.toContain('Keep for one year');
    expect(roundThree.selection.round.body).not.toContain('Log role grants');
    expect(Object.keys(roundThree.optionMap)).toEqual(['1', '2', '3', '4', '5', '6', '7']);

    // Record Round 3 answers via preserved optionMap (including Not sure on Q7) and finish
    recordChoicesReply(model, tracker, '/answer 6A 7D');
    const finished = model.finishInterview(scope);
    expect(finished.status).toBe('interview_complete');
    expect(finished.rounds.map((round) => round.number)).toEqual([1, 2, 3]);
    expect(finished.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'data-guard',
      'audit-lead',
      'ops-guard',
    ]);
    expect(finished.answers).toEqual([
      { questionNumber: 1, text: 'Use scoped permissions' },
      { questionNumber: 2, text: 'Record every change' },
      { questionNumber: 3, text: 'Not sure' },
      { questionNumber: 4, text: 'Keep for one year' },
      { questionNumber: 5, text: 'Log role grants' },
      { questionNumber: 6, text: 'Test restores monthly' },
      { questionNumber: 7, text: 'Not sure' },
    ]);
  });

  it('steers two answer branches from the same initial session into isolated specialists and follow-up rounds', () => {
    const model = createPlanningInterviewModel();
    const branchAScope: PlanningInterviewScope = {
      tenantId: 'tenant-alpha',
      repositoryId: 'payments-api',
      sessionKey: 'branch-a',
    };
    const branchBScope: PlanningInterviewScope = {
      tenantId: 'tenant-alpha',
      repositoryId: 'payments-api',
      sessionKey: 'branch-b',
    };

    const branchA = openInitialRound(model, branchAScope, 3, initialEngagement, roundOneQuestions);
    const branchB = openInitialRound(model, branchBScope, 3, initialEngagement, roundOneQuestions);
    expect(model.getSession(branchAScope)?.rounds).toEqual(model.getSession(branchBScope)?.rounds);
    expect(model.getSession(branchAScope)?.engagements).toEqual(
      model.getSession(branchBScope)?.engagements,
    );

    // Diverging Round 1 answers from the exact same initial questions
    recordChoicesReply(model, branchA.tracker, '/answer 1B 2A 3A');
    recordChoicesReply(model, branchB.tracker, '/answer 1A 2C 3B');

    // Before Round 2 opens, each branch rejects the other branch's specialist candidates
    // and unrelated candidates without mutating either session
    const branchARoundOneSession = model.getSession(branchAScope);
    const branchBRoundOneSession = model.getSession(branchBScope);
    expect(() =>
      applySteeredInterviewRound(model, branchA.tracker, syntheticRules, syntheticCatalog, [
        'incident-alerting',
      ]),
    ).toThrow(/not engaged/i);
    expect(() =>
      applySteeredInterviewRound(model, branchA.tracker, syntheticRules, syntheticCatalog, [
        'unrelated-api-followup',
      ]),
    ).toThrow(/trigger/i);
    expect(() =>
      applySteeredInterviewRound(model, branchB.tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
      ]),
    ).toThrow(/not engaged/i);
    expect(() =>
      applySteeredInterviewRound(model, branchB.tracker, syntheticRules, syntheticCatalog, [
        'unrelated-api-followup',
      ]),
    ).toThrow(/trigger/i);
    expect(model.getSession(branchAScope)).toBe(branchARoundOneSession);
    expect(model.getSession(branchBScope)).toBe(branchBRoundOneSession);

    const branchARoundTwo = applySteeredInterviewRound(
      model,
      branchA.tracker,
      syntheticRules,
      syntheticCatalog,
      ['data-retention', 'audit-trail'],
    );
    const branchBRoundTwo = applySteeredInterviewRound(
      model,
      branchB.tracker,
      syntheticRules,
      syntheticCatalog,
      ['incident-alerting', 'client-compat'],
    );

    expect(branchARoundTwo.session.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'data-guard',
      'audit-lead',
    ]);
    expect(branchBRoundTwo.session.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'sec-ops',
      'compat-guard',
    ]);
    expectRenderedRoundFormatting(branchARoundTwo.selection.round, [
      candidateQuestions.dataRetention,
      candidateQuestions.auditTrail,
    ]);
    expectRenderedRoundFormatting(branchBRoundTwo.selection.round, [
      candidateQuestions.incidentAlerting,
      candidateQuestions.clientCompat,
    ]);

    // Branch-specific option maps preserve distinct Round 2 options for the same question numbers (4 and 5)
    expect(branchA.tracker.optionMap[4]?.A?.text).toBe('Keep for one year');
    expect(branchB.tracker.optionMap[4]?.A?.text).toBe('Alert on admin writes');
    expect(branchA.tracker.questionAnswerRefs[4]?.answerRef).toBe('r1-q1-scoped-permissions');
    expect(branchB.tracker.questionAnswerRefs[4]?.answerRef).toBe('r1-q2-skip-audit-logs');
    expect(branchB.tracker.questionAnswerRefs[5]?.answerRef).toBe('r1-q3-web-and-mobile');

    // Advance Branch B to Round 3 and confirm Branch A remains untouched and rejects Branch B's Round 3 candidate
    const branchABefore = model.getSession(branchAScope);
    recordChoicesReply(model, branchB.tracker, '/answer 4D 5A');
    const branchBRoundThree = applySteeredInterviewRound(
      model,
      branchB.tracker,
      syntheticRules,
      syntheticCatalog,
      ['release-rollout'],
    );
    expect(branchBRoundThree.session.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'sec-ops',
      'compat-guard',
      'release-guard',
    ]);
    expect(branchBRoundThree.questionAnswerRefs[6]).toEqual({
      questionNumber: 6,
      specialistId: 'release-guard',
      candidateId: 'release-rollout',
      triggerRoundNumber: 2,
      triggerQuestionNumber: 5,
      answerRef: 'r2-q5-add-fields-only',
    });
    expectRenderedRoundFormatting(branchBRoundThree.selection.round, [
      candidateQuestions.releaseRollout,
    ]);
    expect(() =>
      applySteeredInterviewRound(model, branchA.tracker, syntheticRules, syntheticCatalog, [
        'release-rollout',
      ]),
    ).toThrow(/not engaged/i);
    expect(model.getSession(branchAScope)).toBe(branchABefore);
  });

  it('rejects unrelated candidates, reused question numbers, invalid later questions, and a fourth question without partially engaging specialists', () => {
    const model = createPlanningInterviewModel();
    const scope: PlanningInterviewScope = {
      tenantId: 'tenant-beta',
      repositoryId: 'ledger',
      sessionKey: 'validation-atomicity',
    };
    const { tracker } = openInitialRound(model, scope, 3, initialEngagement, roundOneQuestions);

    // Answers match rules that would newly engage both data-guard (3 candidates) and audit-lead (1 candidate)
    recordChoicesReply(model, tracker, '/answer 1B 2A 3D');
    const beforeSession = model.getSession(scope)!;
    const beforeOptionMap = tracker.optionMap;
    const beforeRefs = tracker.questionAnswerRefs;
    const beforeRounds = tracker.rounds;

    const assertUntouched = () => {
      expect(model.getSession(scope)).toBe(beforeSession);
      expect(model.getSession(scope)?.engagements).toEqual([initialEngagement]);
      expect(model.getSession(scope)?.rounds).toHaveLength(1);
      expect(tracker.optionMap).toBe(beforeOptionMap);
      expect(tracker.questionAnswerRefs).toBe(beforeRefs);
      expect(tracker.rounds).toBe(beforeRounds);
    };

    // 1. Valid first candidate (newly engaging data-guard) followed by an unrelated candidate
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
        'unrelated-api-followup',
      ]),
    ).toThrow(/trigger/i);
    assertUntouched();

    // 2. Valid first candidate followed by an unresolved candidate ID
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
        'missing-candidate',
      ]),
    ).toThrow(/unresolved/i);
    assertUntouched();

    // 3. Valid first candidate followed by a triggered candidate reusing Round 1's question number (1)
    const reusedNumberCatalog: readonly SteeredQuestionCandidate[] = [
      ...syntheticCatalog.filter((entry) => entry.id !== 'audit-trail'),
      {
        id: 'audit-trail',
        question: { ...candidateQuestions.auditTrail, number: 1 },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, reusedNumberCatalog, [
        'data-retention',
        'audit-trail',
      ]),
    ).toThrow(/already exists/i);
    assertUntouched();

    // 4. Valid first candidate followed by a triggered candidate duplicating the proposed round's number (4)
    const intraRoundDuplicateCatalog: readonly SteeredQuestionCandidate[] = [
      ...syntheticCatalog.filter((entry) => entry.id !== 'audit-trail'),
      {
        id: 'audit-trail',
        question: { ...candidateQuestions.auditTrail, number: 4 },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, intraRoundDuplicateCatalog, [
        'data-retention',
        'audit-trail',
      ]),
    ).toThrow(/unique question numbers/i);
    assertUntouched();

    // 5. Valid first candidate followed by a triggered candidate with an invalid Not sure option
    const brokenNotSureCatalog: readonly SteeredQuestionCandidate[] = [
      ...syntheticCatalog.filter((entry) => entry.id !== 'audit-trail'),
      {
        id: 'audit-trail',
        question: {
          ...candidateQuestions.auditTrail,
          options: candidateQuestions.auditTrail.options.map((option) =>
            option.label === 'Not sure' ? { ...option, text: 'Decide later' } : option,
          ),
        },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, brokenNotSureCatalog, [
        'data-retention',
        'audit-trail',
      ]),
    ).toThrow(/not sure/i);
    assertUntouched();

    // 6. Valid first candidate followed by a triggered candidate owned by an unengaged specialist
    const unengagedOwnerCatalog: readonly SteeredQuestionCandidate[] = [
      ...syntheticCatalog.filter((entry) => entry.id !== 'audit-trail'),
      {
        id: 'audit-trail',
        question: { ...candidateQuestions.auditTrail, specialistId: 'unengaged-reviewer' },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, unengagedOwnerCatalog, [
        'data-retention',
        'audit-trail',
      ]),
    ).toThrow(/not engaged/i);
    assertUntouched();

    // 7. Four valid triggered candidates in one round (exceeds three-question cap)
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
        'audit-trail',
        'data-encryption',
        'data-export',
      ]),
    ).toThrow(/one to three/i);
    assertUntouched();

    // Recovery: a valid two-question round succeeds after all rejected attempts
    const openedRoundTwo = applySteeredInterviewRound(
      model,
      tracker,
      syntheticRules,
      syntheticCatalog,
      ['data-retention', 'audit-trail'],
    );
    expect(openedRoundTwo.recorded.roundNumber).toBe(2);
    expect(openedRoundTwo.session.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'data-guard',
      'audit-lead',
    ]);

    // Round 3 rejecting a reused Round 2 question number (4) also avoids engaging ops-guard
    recordChoicesReply(model, tracker, '/answer 4A 5B');
    const beforeRoundThree = model.getSession(scope)!;
    const reusedRoundTwoNumberCatalog: readonly SteeredQuestionCandidate[] = [
      ...syntheticCatalog.filter((entry) => entry.id !== 'backup-window'),
      {
        id: 'backup-window',
        question: { ...candidateQuestions.backupWindow, number: 4 },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, tracker, syntheticRules, reusedRoundTwoNumberCatalog, [
        'audit-access-window',
        'backup-window',
      ]),
    ).toThrow(/already exists/i);
    expect(model.getSession(scope)).toBe(beforeRoundThree);
    expect(model.getSession(scope)?.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'api-shield',
      'data-guard',
      'audit-lead',
    ]);
  });

  it('checks round limit and completed interview state before applying engagements or opening questions', () => {
    const model = createPlanningInterviewModel();

    // 1. Round limit reached on round 1 when answers would otherwise engage data-guard
    const limitOneScope: PlanningInterviewScope = {
      tenantId: 'tenant-gamma',
      repositoryId: 'billing',
      sessionKey: 'limit-one',
    };
    const limitOne = openInitialRound(
      model,
      limitOneScope,
      1,
      initialEngagement,
      roundOneQuestions,
    );
    recordChoicesReply(model, limitOne.tracker, '/answer 1B 2A 3D');
    const limitOneBefore = model.getSession(limitOneScope)!;

    expect(() =>
      applySteeredInterviewRound(model, limitOne.tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
      ]),
    ).toThrow(/round limit/i);
    expect(model.getSession(limitOneScope)).toBe(limitOneBefore);
    expect(model.getSession(limitOneScope)?.engagements).toEqual([initialEngagement]);
    expect(limitOne.tracker.rounds).toHaveLength(0);
    expect(Object.keys(limitOne.tracker.optionMap)).toEqual(['1', '2', '3']);

    // 2. Round limit reached after Round 2 when Round 2 answers would engage ops-guard
    const limitTwoScope: PlanningInterviewScope = {
      tenantId: 'tenant-gamma',
      repositoryId: 'billing',
      sessionKey: 'limit-two',
    };
    const limitTwo = openInitialRound(
      model,
      limitTwoScope,
      2,
      initialEngagement,
      roundOneQuestions,
    );
    recordChoicesReply(model, limitTwo.tracker, '/answer 1B 2A 3D');
    applySteeredInterviewRound(model, limitTwo.tracker, syntheticRules, syntheticCatalog, [
      'data-retention',
      'audit-trail',
    ]);
    recordChoicesReply(model, limitTwo.tracker, '/answer 4A 5B');
    const limitTwoBefore = model.getSession(limitTwoScope)!;
    const limitTwoOptionMapBefore = limitTwo.tracker.optionMap;
    const limitTwoRefsBefore = limitTwo.tracker.questionAnswerRefs;

    expect(() =>
      applySteeredInterviewRound(model, limitTwo.tracker, syntheticRules, syntheticCatalog, [
        'backup-window',
      ]),
    ).toThrow(/round limit/i);
    expect(model.getSession(limitTwoScope)).toBe(limitTwoBefore);
    expect(
      model.getSession(limitTwoScope)?.engagements.map(({ specialistId }) => specialistId),
    ).toEqual(['api-shield', 'data-guard', 'audit-lead']);
    expect(limitTwo.tracker.optionMap).toBe(limitTwoOptionMapBefore);
    expect(limitTwo.tracker.questionAnswerRefs).toBe(limitTwoRefsBefore);

    // 3. Completed interview with remaining round budget refuses changes before engaging specialists
    const completedEarlyScope: PlanningInterviewScope = {
      tenantId: 'tenant-gamma',
      repositoryId: 'billing',
      sessionKey: 'completed-early',
    };
    const completedEarly = openInitialRound(
      model,
      completedEarlyScope,
      3,
      initialEngagement,
      roundOneQuestions,
    );
    recordChoicesReply(model, completedEarly.tracker, '/answer 1B 2A 3D');
    const finishedEarly = model.finishInterview(completedEarlyScope);
    expect(finishedEarly.status).toBe('interview_complete');

    expect(() =>
      applySteeredInterviewRound(model, completedEarly.tracker, syntheticRules, syntheticCatalog, [
        'data-retention',
      ]),
    ).toThrow(/active interview session/i);
    expect(model.getSession(completedEarlyScope)).toBe(finishedEarly);
    expect(model.getSession(completedEarlyScope)?.engagements).toEqual([initialEngagement]);
    expect(completedEarly.tracker.rounds).toHaveLength(0);

    // 4. Re-entrant mutation finishing the session during candidate inspection prevents engagements
    const reentrantScope: PlanningInterviewScope = {
      tenantId: 'tenant-gamma',
      repositoryId: 'billing',
      sessionKey: 'reentrant-finish',
    };
    const reentrant = openInitialRound(
      model,
      reentrantScope,
      3,
      initialEngagement,
      roundOneQuestions,
    );
    recordChoicesReply(model, reentrant.tracker, '/answer 1B 2A 3D');
    const reentrantCatalog: readonly SteeredQuestionCandidate[] = [
      {
        id: 'data-retention',
        get question(): RoundQuestion {
          model.finishInterview(reentrantScope);
          return candidateQuestions.dataRetention;
        },
      },
    ];
    expect(() =>
      applySteeredInterviewRound(model, reentrant.tracker, syntheticRules, reentrantCatalog, [
        'data-retention',
      ]),
    ).toThrow(/changed during steered round validation/i);
    expect(model.getSession(reentrantScope)?.status).toBe('interview_complete');
    expect(model.getSession(reentrantScope)?.engagements).toEqual([initialEngagement]);
    expect(model.getSession(reentrantScope)?.rounds).toHaveLength(1);

    // 5. Missing session fails before any changes
    const missingTracker: InterviewReplayTracker = {
      scope: {
        tenantId: 'tenant-gamma',
        repositoryId: 'billing',
        sessionKey: 'does-not-exist',
      },
      optionMap: Object.freeze({}),
      questionAnswerRefs: Object.freeze({}),
      rounds: Object.freeze([]),
    };
    expect(() =>
      applySteeredInterviewRound(model, missingTracker, syntheticRules, syntheticCatalog, [
        'data-retention',
      ]),
    ).toThrow(/active interview session/i);
  });

  it('keeps formatted reasons, Why it matters, and Not sure choices attached to the right specialist across a three-specialist round', () => {
    const model = createPlanningInterviewModel();
    const scope: PlanningInterviewScope = {
      tenantId: 'tenant-delta',
      repositoryId: 'checkout',
      sessionKey: 'specialist-binding',
    };
    const { tracker } = openInitialRound(model, scope, 2, initialEngagement, roundOneQuestions);

    // Answer Q1 & Q2 with option text and Q3 with sensitive free text that matches no steering rule
    recordChoicesReply(model, tracker, '/answer 1B 2A');
    model.recordAnswer(scope, {
      questionNumber: 3,
      text: 'Confidential internal mobile roadmap note',
    });

    const threeSpecialistRules: readonly SteeringRule[] = [
      ...syntheticRules,
      {
        questionNumber: 3,
        answerText: 'Confidential internal mobile roadmap note',
        answerRef: 'r1-q3-roadmap-ref',
        specialistId: 'ops-guard',
        reason: 'Roadmap note requires operational capacity check.',
        nextQuestionCandidates: ['ops-capacity'],
      },
    ];

    const dataQuestion = makeQuestion({
      number: 4,
      specialistId: 'data-guard',
      prompt: 'How should token scopes be purged?',
      whyItMatters: 'Data purge schedules bound personal record risk.',
      keys: ['Z', 'M', 'Q', 'N'],
      recommended: ['Purge daily', 'Daily purges keep expired grants out of storage.'],
      standardPractice: ['Purge weekly', 'Weekly batches reduce delete churn.'],
      caution: ['Purge manually', 'Manual deletion invites stale tokens.'],
      notSureReason: 'Confirm purge SLA with data stewardship.',
    });
    const auditQuestion = makeQuestion({
      number: 5,
      specialistId: 'audit-lead',
      prompt: 'How should audit signatures be anchored?',
      whyItMatters: 'Anchored digests detect retroactive log tampering.',
      keys: ['K', 'P', 'R', 'U'],
      recommended: ['Anchor hourly', 'Hourly anchoring narrows tamper windows.'],
      standardPractice: ['Anchor nightly', 'Nightly digests match batch exports.'],
      caution: ['Skip anchoring', 'Unanchored logs lack integrity proof.'],
      notSureReason: 'Verify audit anchoring policy with external auditors.',
    });
    const opsQuestion = makeQuestion({
      number: 6,
      specialistId: 'ops-guard',
      prompt: 'What failover budget applies to token checks?',
      whyItMatters: 'Failover budgets protect checkout latency targets.',
      keys: ['A', 'B', 'C', 'D'],
      recommended: ['Replicate active-active', 'Active replicas keep failover instant.'],
      standardPractice: ['Use warm standby', 'Warm standby cuts idle cluster cost.'],
      caution: ['Fail open on outage', 'Failing open bypasses scope enforcement.'],
      notSureReason: 'Check checkout latency SLO with operations.',
    });

    const threeSpecialistCatalog: readonly SteeredQuestionCandidate[] = [
      { id: 'data-retention', question: dataQuestion },
      { id: 'audit-trail', question: auditQuestion },
      { id: 'ops-capacity', question: opsQuestion },
    ];

    const roundTwo = applySteeredInterviewRound(
      model,
      tracker,
      threeSpecialistRules,
      threeSpecialistCatalog,
      ['data-retention', 'audit-trail', 'ops-capacity'],
    );

    expectRenderedRoundFormatting(roundTwo.selection.round, [
      dataQuestion,
      auditQuestion,
      opsQuestion,
    ]);
    expect(roundTwo.selection.round.body).not.toContain(
      'Confidential internal mobile roadmap note',
    );
    expect(JSON.stringify(roundTwo.questionAnswerRefs)).not.toContain(
      'Confidential internal mobile roadmap note',
    );
    expect(roundTwo.questionAnswerRefs[6]).toEqual({
      questionNumber: 6,
      specialistId: 'ops-guard',
      candidateId: 'ops-capacity',
      triggerRoundNumber: 1,
      triggerQuestionNumber: 3,
      answerRef: 'r1-q3-roadmap-ref',
    });

    // Resolve non-alphabetical choices including a Not sure answer attached to audit-lead (5U)
    recordChoicesReply(model, tracker, '/answer 4Z 5U 6C');
    expect(model.getSession(scope)?.answers.slice(-3)).toEqual([
      { questionNumber: 4, text: 'Purge daily' },
      { questionNumber: 5, text: 'Not sure' },
      { questionNumber: 6, text: 'Fail open on outage' },
    ]);
  });
});
