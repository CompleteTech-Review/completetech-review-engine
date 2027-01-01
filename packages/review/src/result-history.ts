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

/** Capture a dense, validated roster by index so custom iterators cannot omit agents. */
export function captureRequiredAgents(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256) return undefined;
  const required: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const agent = value[index];
    if (!identifier(agent) || seen.has(agent)) return undefined;
    seen.add(agent);
    required.push(agent);
  }
  return required;
}

/** Project a trusted, complete PR-scoped snapshot; does not establish current head or authorize publication. */
export function projectResultHistory(input: ResultHistoryInput): {
  history: (HistoricalResult & { stale: boolean })[];
  conclusion: ResultOutcome;
} {
  const headSha = input?.headSha;
  if (!input || !sha(headSha) || !Array.isArray(input.results)) {
    throw new Error('Invalid result history');
  }
  const capturedRequiredAgents = captureRequiredAgents(input.requiredAgents);
  if (!capturedRequiredAgents) throw new Error('Invalid result history');
  const ids = new Set<string>();
  const current = new Map<string, ResultOutcome>();
  const history: (HistoricalResult & { stale: boolean })[] = [];
  for (let index = 0; index < input.results.length; index += 1) {
    const result = input.results[index];
    const id = result?.id;
    const agentId = result?.agentId;
    const resultHeadSha = result?.headSha;
    const outcome = result?.outcome;
    if (
      !result ||
      !identifier(id) ||
      ids.has(id) ||
      !identifier(agentId) ||
      !sha(resultHeadSha) ||
      resultHeadSha.length !== headSha.length ||
      !['blocking', 'non_blocking', 'incomplete'].includes(outcome)
    ) {
      throw new Error('Invalid result history');
    }
    ids.add(id);
    const stale = resultHeadSha !== headSha;
    if (!stale) {
      if (current.has(agentId)) throw new Error('Ambiguous current results');
      current.set(agentId, outcome);
    }
    history.push({
      id,
      agentId,
      headSha: resultHeadSha,
      outcome,
      stale,
    });
  }
  let incomplete = false;
  for (const agent of capturedRequiredAgents) {
    if (!current.has(agent) || current.get(agent) === 'incomplete') incomplete = true;
  }
  let blocking = false;
  for (const outcome of current.values()) {
    if (outcome === 'blocking') blocking = true;
  }
  return {
    history,
    conclusion: incomplete ? 'incomplete' : blocking ? 'blocking' : 'non_blocking',
  };
}
