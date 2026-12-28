import type {
  PlanningInterviewScope,
  PlanningSession,
  SpecialistEngagement,
} from './planning-interview.js';

/** Caller-defined exact answer match and its steering effect. */
export interface SteeringRule {
  readonly questionNumber: number;
  readonly answerText: string;
  readonly answerRef: string;
  readonly specialistId: string;
  readonly reason: string;
  readonly nextQuestionCandidates: readonly string[];
}

export interface AnswerSteeringRecord {
  readonly roundNumber: number;
  readonly questionNumber: number;
  readonly answerRef: string;
  readonly specialistId: string;
  readonly newlyEngaged: boolean;
  readonly nextQuestionCandidates: readonly string[];
}

export interface AnswerSteeringProjection {
  readonly scope: PlanningInterviewScope;
  readonly engagements: readonly SpecialistEngagement[];
  readonly records: readonly AnswerSteeringRecord[];
  readonly nextQuestionCandidates: readonly string[];
}

function nonblank(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Derive steering from an accepted session snapshot and explicit rules, without side effects. */
export function projectAnswerSteering(
  session: PlanningSession,
  rules: readonly SteeringRule[],
): AnswerSteeringProjection {
  const questionRounds = new Map<number, number>();
  for (const round of session.rounds) {
    for (const question of round.questions) {
      if (questionRounds.has(question.number)) throw new Error('Duplicate question number');
      questionRounds.set(question.number, round.number);
    }
  }
  const answers = new Set<number>();
  for (const answer of session.answers) {
    if (!questionRounds.has(answer.questionNumber)) throw new Error('Unknown answer question');
    if (answers.has(answer.questionNumber)) throw new Error('Duplicate answer question');
    answers.add(answer.questionNumber);
  }
  for (const rule of rules) {
    if (
      !Number.isSafeInteger(rule.questionNumber) ||
      rule.questionNumber <= 0 ||
      !nonblank(rule.answerText) ||
      !nonblank(rule.answerRef) ||
      !nonblank(rule.specialistId) ||
      !nonblank(rule.reason) ||
      !Array.isArray(rule.nextQuestionCandidates) ||
      ![...rule.nextQuestionCandidates].every(nonblank)
    ) {
      throw new Error('Invalid steering rule');
    }
  }

  const engagements = session.engagements.map(({ specialistId, reason }) => ({
    specialistId,
    reason,
  }));
  const engaged = new Set(engagements.map(({ specialistId }) => specialistId));
  const records: AnswerSteeringRecord[] = [];
  const candidates = new Set<string>();
  const triggers = new Map<string, string>();
  for (const answer of session.answers) {
    for (const rule of rules) {
      if (rule.questionNumber !== answer.questionNumber || rule.answerText !== answer.text)
        continue;
      const key = JSON.stringify([rule.questionNumber, rule.answerRef, rule.specialistId]);
      const effect = JSON.stringify([rule.reason, rule.nextQuestionCandidates]);
      const previous = triggers.get(key);
      if (previous !== undefined) {
        if (previous !== effect) throw new Error('Conflicting steering rules for trigger');
        continue;
      }
      triggers.set(key, effect);
      const newlyEngaged = !engaged.has(rule.specialistId);
      if (newlyEngaged) {
        engaged.add(rule.specialistId);
        engagements.push({ specialistId: rule.specialistId, reason: rule.reason });
      }
      const nextQuestionCandidates = [...new Set(rule.nextQuestionCandidates)];
      for (const candidate of nextQuestionCandidates) candidates.add(candidate);
      records.push({
        roundNumber: questionRounds.get(answer.questionNumber)!,
        questionNumber: answer.questionNumber,
        answerRef: rule.answerRef,
        specialistId: rule.specialistId,
        newlyEngaged,
        nextQuestionCandidates,
      });
    }
  }
  return {
    scope: {
      tenantId: session.tenantId,
      repositoryId: session.repositoryId,
      sessionKey: session.sessionKey,
    },
    engagements,
    records,
    nextQuestionCandidates: [...candidates],
  };
}
