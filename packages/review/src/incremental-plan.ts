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
  const baseSha = input?.baseSha;
  const headSha = input?.headSha;
  const changes = input?.changes;
  const inputAgents = input?.agents;
  const findings = input?.findings;
  if (
    !input ||
    !sha(baseSha) ||
    !sha(headSha) ||
    baseSha.length !== headSha.length ||
    baseSha === headSha ||
    !Array.isArray(changes) ||
    changes.length > 300 ||
    !Array.isArray(inputAgents) ||
    inputAgents.length > 256 ||
    !Array.isArray(findings) ||
    findings.length > 10000
  )
    throw new Error('Invalid incremental review input');
  const changed = new Set<string>();
  const current = new Set<string>();
  for (let i = 0; i < changes.length; i++) {
    if (!Object.hasOwn(changes, i)) throw new Error('Invalid incremental review input');
    const change = changes[i];
    const changedPath = change?.path;
    const previousPath = change?.previousPath;
    if (
      !change ||
      !path(changedPath) ||
      current.has(changedPath) ||
      (previousPath !== undefined && !path(previousPath))
    )
      throw new Error('Invalid incremental review input');
    current.add(changedPath);
    changed.add(changedPath);
    if (previousPath !== undefined) changed.add(previousPath);
  }
  const agents: string[] = [];
  const agentIds = new Set<string>();
  let scopeCount = 0;
  for (let i = 0; i < inputAgents.length; i++) {
    if (!Object.hasOwn(inputAgents, i)) throw new Error('Invalid incremental review input');
    const agent = inputAgents[i];
    const agentId = agent?.id;
    const paths = agent?.paths;
    if (!agent || !identifier(agentId) || agentIds.has(agentId) || !Array.isArray(paths))
      throw new Error('Invalid incremental review input');
    agentIds.add(agentId);
    scopeCount += paths.length;
    if (scopeCount > 30000) throw new Error('Invalid incremental review input');
    const scopePaths = new Set<string>();
    let overlaps = false;
    for (let j = 0; j < paths.length; j++) {
      if (!Object.hasOwn(paths, j)) throw new Error('Invalid incremental review input');
      const scopePath = paths[j];
      if (!path(scopePath) || scopePaths.has(scopePath))
        throw new Error('Invalid incremental review input');
      scopePaths.add(scopePath);
      if (changed.has(scopePath)) overlaps = true;
    }
    if (overlaps) agents.push(agentId);
  }
  const findingIds = new Set<string>();
  const verifications: { findingId: string; headSha: string }[] = [];
  for (let i = 0; i < findings.length; i++) {
    if (!Object.hasOwn(findings, i)) throw new Error('Invalid incremental review input');
    const finding = findings[i];
    const findingId = finding?.id;
    const status = finding?.status;
    if (
      !finding ||
      !identifier(findingId) ||
      findingIds.has(findingId) ||
      (status !== 'open' && status !== 'closed')
    )
      throw new Error('Invalid incremental review input');
    findingIds.add(findingId);
    if (status === 'open') verifications.push({ findingId, headSha });
  }
  return {
    baseSha,
    headSha,
    agents: agents.sort(),
    verifications: verifications.sort((a, b) =>
      a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0,
    ),
  };
}
