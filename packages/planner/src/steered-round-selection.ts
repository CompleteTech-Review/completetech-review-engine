import { projectAnswerSteering, type SteeringRule } from './answer-steering-record.js';
import {
  composeInterviewRound,
  type ComposedInterviewRound,
  type RoundQuestion,
} from './compose-interview-round.js';
import type { PlanningSession } from './planning-interview.js';

export interface SteeredQuestionCandidate {
  readonly id: string;
  readonly question: RoundQuestion;
}

export interface SelectedQuestionTrigger {
  readonly candidateId: string;
  readonly roundNumber: number;
  readonly questionNumber: number;
  readonly answerRef: string;
}

export interface SteeredRoundSelection {
  readonly round: ComposedInterviewRound;
  readonly triggers: readonly SelectedQuestionTrigger[];
}

/** Resolve caller-selected questions against exact answer triggers, without side effects. */
export function composeSteeredInterviewRound(
  session: PlanningSession,
  rules: readonly SteeringRule[],
  candidates: readonly SteeredQuestionCandidate[],
  selectedCandidateIds: readonly string[],
): SteeredRoundSelection {
  if (session.status !== 'interviewing') throw new Error('Expected an active interview session');
  if (session.rounds.length >= session.roundLimit) throw new Error('Interview round limit reached');
  if (
    !Array.isArray(selectedCandidateIds) ||
    selectedCandidateIds.length < 1 ||
    selectedCandidateIds.length > 3
  )
    throw new Error('Expected one to three selected question candidates');
  if (!Array.isArray(candidates)) throw new Error('Expected a candidate catalog');

  const projection = projectAnswerSteering(session, rules);
  const catalog = new Map<string, SteeredQuestionCandidate>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.id !== 'string' || candidate.id.trim().length === 0)
      throw new Error('Invalid question candidate');
    if (catalog.has(candidate.id)) throw new Error('Duplicate question candidate ID');
    catalog.set(candidate.id, candidate);
  }

  const priorNumbers = new Set(
    session.rounds.flatMap((round) => round.questions.map(({ number }) => number)),
  );
  const selected = new Set<string>();
  const questions: RoundQuestion[] = [];
  const triggers: SelectedQuestionTrigger[] = [];
  const engaged = new Set(projection.engagements.map(({ specialistId }) => specialistId));
  for (const id of selectedCandidateIds) {
    if (typeof id !== 'string' || id.trim().length === 0 || selected.has(id))
      throw new Error('Expected unique selected question candidate IDs');
    selected.add(id);
    const candidate = catalog.get(id);
    if (!candidate) throw new Error('Unresolved question candidate');
    const question = candidate.question;
    if (!question || typeof question !== 'object') throw new Error('Invalid question candidate');
    if (priorNumbers.has(question.number))
      throw new Error('Question number already exists in the session');
    if (!engaged.has(question.specialistId)) throw new Error('Question specialist is not engaged');
    const trigger = projection.records.find((record) => record.nextQuestionCandidates.includes(id));
    if (!trigger) throw new Error('Question candidate has no matching answer trigger');
    questions.push(question);
    triggers.push({
      candidateId: id,
      roundNumber: trigger.roundNumber,
      questionNumber: trigger.questionNumber,
      answerRef: trigger.answerRef,
    });
  }

  return Object.freeze({
    round: composeInterviewRound([...engaged], questions),
    triggers: Object.freeze(triggers),
  });
}
