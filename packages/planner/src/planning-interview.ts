export interface PlanningInterviewScope {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly sessionKey: string;
}

export interface Question {
  readonly number: number;
  readonly specialistId: string;
  readonly prompt: string;
}

export interface Answer {
  readonly questionNumber: number;
  readonly text: string;
}

export interface SpecialistEngagement {
  readonly specialistId: string;
  readonly reason: string;
}

export interface InterviewRound {
  readonly number: number;
  readonly questions: readonly Question[];
}

export interface PlanningSession extends PlanningInterviewScope {
  readonly roundLimit: number;
  readonly status: 'interviewing' | 'interview_complete';
  readonly rounds: readonly InterviewRound[];
  readonly answers: readonly Answer[];
  readonly engagements: readonly SpecialistEngagement[];
}

export interface PlanningInterviewModel {
  startSession(scope: PlanningInterviewScope, roundLimit: number): PlanningSession;
  getSession(scope: PlanningInterviewScope): PlanningSession | undefined;
  engageSpecialist(
    scope: PlanningInterviewScope,
    engagement: SpecialistEngagement,
  ): PlanningSession;
  openRound(scope: PlanningInterviewScope, questions: readonly Question[]): PlanningSession;
  recordAnswer(scope: PlanningInterviewScope, answer: Answer): PlanningSession;
  finishInterview(scope: PlanningInterviewScope): PlanningSession;
}

function requireNonblank(value: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Expected a nonblank string');
  }
}

function requirePositiveInteger(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Expected a positive safe integer');
  }
}

function scopeKey({ tenantId, repositoryId, sessionKey }: PlanningInterviewScope): string {
  requireNonblank(tenantId);
  requireNonblank(repositoryId);
  requireNonblank(sessionKey);
  return JSON.stringify([tenantId, repositoryId, sessionKey]);
}

export function createPlanningInterviewModel(): PlanningInterviewModel {
  const sessions = new Map<string, PlanningSession>();

  function publish(key: string, session: PlanningSession): PlanningSession {
    const snapshot = Object.freeze(session);
    sessions.set(key, snapshot);
    return snapshot;
  }

  function update(
    key: string,
    change: (session: PlanningSession) => PlanningSession,
  ): PlanningSession {
    const session = sessions.get(key);
    if (session?.status !== 'interviewing') {
      throw new Error('Expected an active interview session');
    }
    return publish(key, change(session));
  }

  return {
    startSession({ tenantId, repositoryId, sessionKey }, roundLimit) {
      const scope = { tenantId, repositoryId, sessionKey };
      const key = scopeKey(scope);
      requirePositiveInteger(roundLimit);
      if (sessions.has(key)) {
        throw new Error('Interview session already exists');
      }

      return publish(key, {
        ...scope,
        roundLimit,
        status: 'interviewing',
        rounds: Object.freeze([]),
        answers: Object.freeze([]),
        engagements: Object.freeze([]),
      });
    },

    getSession(scope) {
      return sessions.get(scopeKey(scope));
    },

    engageSpecialist(scope, input) {
      const key = scopeKey(scope);
      const { specialistId, reason } = input;
      return update(key, (session) => {
        requireNonblank(specialistId);
        requireNonblank(reason);
        if (session.engagements.some((engagement) => engagement.specialistId === specialistId)) {
          throw new Error('Specialist is already engaged');
        }

        const engagement = Object.freeze({ specialistId, reason });
        return { ...session, engagements: Object.freeze([...session.engagements, engagement]) };
      });
    },

    openRound(scope, questions) {
      const key = scopeKey(scope);
      const copies: Question[] = [];
      for (const question of questions) {
        if (copies.length === 3) {
          throw new Error('Expected one to three questions per round');
        }
        const { number, specialistId, prompt } = question;
        copies.push(Object.freeze({ number, specialistId, prompt }));
      }
      if (copies.length === 0) {
        throw new Error('Expected one to three questions per round');
      }
      return update(key, (session) => {
        if (session.rounds.length >= session.roundLimit) {
          throw new Error('Interview round limit reached');
        }
        const questionNumbers = new Set(
          session.rounds.flatMap((round) => round.questions.map((question) => question.number)),
        );
        const specialistIds = new Set(
          session.engagements.map((engagement) => engagement.specialistId),
        );
        for (const { number, specialistId, prompt } of copies) {
          requirePositiveInteger(number);
          requireNonblank(prompt);
          if (!specialistIds.has(specialistId)) {
            throw new Error('Question specialist is not engaged');
          }
          if (questionNumbers.has(number)) {
            throw new Error('Question number already exists in the session');
          }
          questionNumbers.add(number);
        }

        const round = Object.freeze({
          number: session.rounds.length + 1,
          questions: Object.freeze(copies),
        });
        return { ...session, rounds: Object.freeze([...session.rounds, round]) };
      });
    },

    recordAnswer(scope, input) {
      const key = scopeKey(scope);
      const { questionNumber, text } = input;
      return update(key, (session) => {
        requirePositiveInteger(questionNumber);
        requireNonblank(text);
        const questionExists = session.rounds.some((round) =>
          round.questions.some((question) => question.number === questionNumber),
        );
        if (!questionExists) {
          throw new Error('Question does not exist in the session');
        }
        if (session.answers.some((answer) => answer.questionNumber === questionNumber)) {
          throw new Error('Question has already been answered');
        }

        const answer = Object.freeze({ questionNumber, text });
        return { ...session, answers: Object.freeze([...session.answers, answer]) };
      });
    },

    finishInterview(scope) {
      return update(scopeKey(scope), (session) => ({ ...session, status: 'interview_complete' }));
    },
  };
}
