/** A trusted caller supplies complete, exact path scopes and the complete finding set. */
export interface IncrementalReviewInput {
  readonly baseSha: string;
  readonly headSha: string;
  readonly changes: readonly { readonly path: string; readonly previousPath?: string }[];
  readonly agents: readonly { readonly id: string; readonly paths: readonly string[] }[];
  readonly findings: readonly { readonly id: string; readonly status: 'open' | 'closed' }[];
}

function safeText(value: string): boolean {
  return !Array.from(value).some((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff);
  });
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    safeText(value) &&
    value.trim() === value
  );
}

function path(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    safeText(value) &&
    !value.includes('\\') &&
    !value.split('/').some((part) => !part || part === '.' || part === '..')
  );
}

/** Compute work only; this does not authenticate input or execute a review. */
export function planIncrementalReview(input: IncrementalReviewInput): {
  baseSha: string;
  headSha: string;
  agents: string[];
  verifications: { findingId: string; headSha: string }[];
} {
  const sha = (value: unknown): value is string =>
    typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value);
  if (
    !input ||
    !sha(input.baseSha) ||
    !sha(input.headSha) ||
    input.baseSha.length !== input.headSha.length ||
    input.baseSha === input.headSha ||
    !Array.isArray(input.changes) ||
    input.changes.length > 300 ||
    !Array.isArray(input.agents) ||
    input.agents.length > 256 ||
    !Array.isArray(input.findings) ||
    input.findings.length > 10000
  )
    throw new Error('Invalid incremental review input');
  const changed = new Set<string>();
  const current = new Set<string>();
  for (const change of input.changes) {
    if (
      !change ||
      !path(change.path) ||
      current.has(change.path) ||
      (change.previousPath !== undefined && !path(change.previousPath))
    )
      throw new Error('Invalid incremental review input');
    current.add(change.path);
    changed.add(change.path);
    if (change.previousPath !== undefined) changed.add(change.previousPath);
  }
  const agents: string[] = [];
  const agentIds = new Set<string>();
  let scopeCount = 0;
  for (const agent of input.agents) {
    if (!agent || !identifier(agent.id) || agentIds.has(agent.id) || !Array.isArray(agent.paths))
      throw new Error('Invalid incremental review input');
    agentIds.add(agent.id);
    scopeCount += agent.paths.length;
    if (scopeCount > 30000) throw new Error('Invalid incremental review input');
    const scopePaths = new Set<string>();
    let overlaps = false;
    for (let i = 0; i < agent.paths.length; i++) {
      const scopePath = agent.paths[i];
      if (!Object.hasOwn(agent.paths, i) || !path(scopePath) || scopePaths.has(scopePath))
        throw new Error('Invalid incremental review input');
      scopePaths.add(scopePath);
      if (changed.has(scopePath)) overlaps = true;
    }
    if (overlaps) agents.push(agent.id);
  }
  const findingIds = new Set<string>();
  const verifications: { findingId: string; headSha: string }[] = [];
  for (const finding of input.findings) {
    if (
      !finding ||
      !identifier(finding.id) ||
      findingIds.has(finding.id) ||
      (finding.status !== 'open' && finding.status !== 'closed')
    )
      throw new Error('Invalid incremental review input');
    findingIds.add(finding.id);
    if (finding.status === 'open')
      verifications.push({ findingId: finding.id, headSha: input.headSha });
  }
  return {
    baseSha: input.baseSha,
    headSha: input.headSha,
    agents: agents.sort(),
    verifications: verifications.sort((a, b) =>
      a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0,
    ),
  };
}
