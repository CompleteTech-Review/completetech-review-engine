import type { ScopingCorpus } from './scoping-corpus.js';

/** Outcomes are supplied by the replay assessor, not inferred from interview text. */
export interface ScopingReplay {
  fixtureVersion: string;
  cases: {
    caseId: string;
    completed: boolean;
    rounds: number | null;
    requirements: { requirementId: string; answerIds: string[]; covered: boolean }[];
    contradictions: { contradictionId: string; answerIds: string[]; caught: boolean }[];
  }[];
}

function invalid(): never {
  throw new Error('Invalid scoping replay');
}
function addSafe(total: number, value: number): number {
  const next = total + value;
  if (!Number.isSafeInteger(next)) invalid();
  return next;
}
function matchingAnswers(actual: string[], expected: string[]): boolean {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const supplied = new Set(actual);
  return supplied.size === actual.length && expected.every((id) => supplied.has(id));
}
function rate(numerator: number, denominator: number): number | null {
  return denominator ? numerator / denominator : null;
}

/** Compare explicit, case-local labels with a trusted, validated local corpus. */
export function scoreScopingReplay(corpus: ScopingCorpus, replay: ScopingReplay) {
  if (!replay || replay.fixtureVersion !== corpus.version || !Array.isArray(replay.cases))
    invalid();
  const inputs = new Map<string, ScopingReplay['cases'][number]>();
  for (const input of replay.cases) {
    if (
      !input ||
      !corpus.cases.some((item) => item.id === input.caseId) ||
      inputs.has(input.caseId) ||
      typeof input.completed !== 'boolean' ||
      !Array.isArray(input.requirements) ||
      !Array.isArray(input.contradictions) ||
      (input.rounds !== null && (!Number.isSafeInteger(input.rounds) || input.rounds < 1)) ||
      (!input.completed && input.rounds !== null)
    )
      invalid();
    inputs.set(input.caseId, input);
  }
  const cases = corpus.cases.map((item) => {
    const input = inputs.get(item.id);
    const requirements = new Set<string>();
    const contradictions = new Set<string>();
    let requirementsCovered = 0;
    let contradictionCount = 0;
    for (const result of input?.requirements ?? []) {
      const expected = item.requirements.find((entry) => entry.id === result?.requirementId);
      if (
        !expected ||
        requirements.has(result.requirementId) ||
        typeof result.covered !== 'boolean' ||
        !matchingAnswers(result.answerIds, expected.answerIds)
      )
        invalid();
      requirements.add(result.requirementId);
      if (result.covered) requirementsCovered++;
    }
    for (const result of input?.contradictions ?? []) {
      const expected = item.contradictions.find((entry) => entry.id === result?.contradictionId);
      if (
        !expected ||
        contradictions.has(result.contradictionId) ||
        typeof result.caught !== 'boolean' ||
        !matchingAnswers(result.answerIds, expected.answerIds)
      )
        invalid();
      contradictions.add(result.contradictionId);
      if (result.caught) contradictionCount++;
    }
    const complete =
      !!input?.completed &&
      input.rounds !== null &&
      requirements.size === item.requirements.length &&
      contradictions.size === item.contradictions.length;
    return {
      caseId: item.id,
      status: complete ? ('complete' as const) : ('incomplete' as const),
      requirementsCovered,
      requirementsExpected: item.requirements.length,
      contradictionsCount: contradictionCount,
      contradictionsExpected: item.contradictions.length,
      requirementCoverage: complete ? rate(requirementsCovered, item.requirements.length) : null,
      contradictionsCaught: complete ? rate(contradictionCount, item.contradictions.length) : null,
      roundsToCompletion: complete ? input.rounds : null,
    };
  });
  const complete = cases.length > 0 && cases.every((item) => item.status === 'complete');
  const requirementsCovered = cases.reduce((sum, item) => sum + item.requirementsCovered, 0);
  const requirementsExpected = cases.reduce((sum, item) => sum + item.requirementsExpected, 0);
  const contradictionsCount = cases.reduce((sum, item) => sum + item.contradictionsCount, 0);
  const contradictionsExpected = cases.reduce((sum, item) => sum + item.contradictionsExpected, 0);
  const totalRounds = cases.reduce((sum, item) => addSafe(sum, item.roundsToCompletion ?? 0), 0);
  return {
    version: 1 as const,
    fixtureVersion: corpus.version,
    cases,
    aggregate: {
      status: complete ? ('complete' as const) : ('incomplete' as const),
      requirementsCovered,
      requirementsExpected,
      contradictionsCount,
      contradictionsExpected,
      requirementCoverage: complete ? rate(requirementsCovered, requirementsExpected) : null,
      contradictionsCaught: complete ? rate(contradictionsCount, contradictionsExpected) : null,
      meanRoundsToCompletion: complete ? totalRounds / cases.length : null,
    },
  };
}
