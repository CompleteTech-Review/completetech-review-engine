export type ResultOutcome = 'blocking' | 'non_blocking' | 'incomplete';

export interface HistoricalResult {
  readonly id: string;
  readonly agentId: string;
  readonly headSha: string;
  readonly outcome: ResultOutcome;
}

export interface ResultHistoryInput {
  readonly headSha: string;
  readonly requiredAgents: readonly string[];
  readonly results: readonly HistoricalResult[];
}

const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !Array.from(value).some((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff);
  });

/** Project a trusted, complete PR-scoped snapshot; does not establish current head or authorize publication. */
export function projectResultHistory(input: ResultHistoryInput): {
  history: (HistoricalResult & { stale: boolean })[];
  conclusion: ResultOutcome;
} {
  if (
    !input ||
    !sha(input.headSha) ||
    !Array.isArray(input.requiredAgents) ||
    input.requiredAgents.length === 0 ||
    input.requiredAgents.length > 256 ||
    !Array.isArray(input.results) ||
    input.results.length > 10000
  ) {
    throw new Error('Invalid result history');
  }
  const required = new Set<string>();
  for (const agent of input.requiredAgents) {
    if (!identifier(agent) || required.has(agent)) throw new Error('Invalid result history');
    required.add(agent);
  }
  const ids = new Set<string>();
  const current = new Map<string, ResultOutcome>();
  const history: (HistoricalResult & { stale: boolean })[] = [];
  for (const result of input.results) {
    if (
      !result ||
      !identifier(result.id) ||
      ids.has(result.id) ||
      !identifier(result.agentId) ||
      !sha(result.headSha) ||
      result.headSha.length !== input.headSha.length ||
      !['blocking', 'non_blocking', 'incomplete'].includes(result.outcome)
    ) {
      throw new Error('Invalid result history');
    }
    ids.add(result.id);
    const stale = result.headSha !== input.headSha;
    if (!stale) {
      if (current.has(result.agentId)) throw new Error('Ambiguous current results');
      current.set(result.agentId, result.outcome);
    }
    history.push({
      id: result.id,
      agentId: result.agentId,
      headSha: result.headSha,
      outcome: result.outcome,
      stale,
    });
  }
  const incomplete = [...required].some(
    (agent) => !current.has(agent) || current.get(agent) === 'incomplete',
  );
  const blocking = [...current.values()].includes('blocking');
  return {
    history,
    conclusion: incomplete ? 'incomplete' : blocking ? 'blocking' : 'non_blocking',
  };
}
