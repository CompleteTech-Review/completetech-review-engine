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

export interface CandidateSteeringTrigger {
  readonly roundNumber: number;
  readonly questionNumber: number;
  readonly answerRef: string;
  readonly specialistId: string;
}

export interface SelectedQuestionTrace {
  readonly candidateId: string;
  readonly triggers: readonly CandidateSteeringTrigger[];
}

export interface SteeredRoundSelectionTrace {
  readonly round: ComposedInterviewRound;
  readonly traces: readonly SelectedQuestionTrace[];
}

function resolveSteeredRoundSelection(
  session: PlanningSession,
  rules: readonly SteeringRule[],
  candidates: readonly SteeredQuestionCandidate[],
  selectedCandidateIds: readonly string[],
): SteeredRoundSelectionTrace {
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
  const traces: SelectedQuestionTrace[] = [];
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
    const seen = new Set<string>();
    const triggers: CandidateSteeringTrigger[] = [];
    for (const record of projection.records) {
      if (!record.nextQuestionCandidates.includes(id)) continue;
      const key = JSON.stringify([
        record.roundNumber,
        record.questionNumber,
        record.answerRef,
        record.specialistId,
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      triggers.push(
        Object.freeze({
          roundNumber: record.roundNumber,
          questionNumber: record.questionNumber,
          answerRef: record.answerRef,
          specialistId: record.specialistId,
        }),
      );
    }
    if (triggers.length === 0) throw new Error('Question candidate has no matching answer trigger');
    questions.push(question);
    traces.push(Object.freeze({ candidateId: id, triggers: Object.freeze(triggers) }));
  }

  return Object.freeze({
    round: composeInterviewRound([...engaged], questions),
    traces: Object.freeze(traces),
  });
}

/** Resolve caller-selected questions against exact answer triggers, without side effects. */
export function composeSteeredInterviewRound(
  session: PlanningSession,
  rules: readonly SteeringRule[],
  candidates: readonly SteeredQuestionCandidate[],
  selectedCandidateIds: readonly string[],
): SteeredRoundSelection {
  const { round, traces } = resolveSteeredRoundSelection(
    session,
    rules,
    candidates,
    selectedCandidateIds,
  );
  const triggers: SelectedQuestionTrigger[] = traces.map((trace) => {
    const first = trace.triggers[0]!;
    return Object.freeze({
      candidateId: trace.candidateId,
      roundNumber: first.roundNumber,
      questionNumber: first.questionNumber,
      answerRef: first.answerRef,
    });
  });

  return Object.freeze({
    round,
    triggers: Object.freeze(triggers),
  });
}

/** Resolve caller-selected questions with complete deduplicated trigger provenance per candidate. */
export function composeSteeredInterviewRoundTrace(
  session: PlanningSession,
  rules: readonly SteeringRule[],
  candidates: readonly SteeredQuestionCandidate[],
  selectedCandidateIds: readonly string[],
): SteeredRoundSelectionTrace {
  return resolveSteeredRoundSelection(session, rules, candidates, selectedCandidateIds);
}
