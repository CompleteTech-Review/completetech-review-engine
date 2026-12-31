import { planIncrementalReview, type IncrementalReviewInput } from './incremental-plan.js';

const MAX_CHANGES = 300;
const MAX_AGENTS = 256;
const MAX_SCOPE_PATHS = 30_000;
const MAX_FINDINGS = 10_000;

/** Hard upper bound on total agent-to-path attribution matches emitted in one explanation. */
export const MAX_INCREMENTAL_ATTRIBUTION_MATCHES = 10_000;

export type IncrementalPathSide = 'current' | 'old';

export interface IncrementalPathMatch {
  readonly path: string;
  readonly side: IncrementalPathSide;
  readonly previousPath?: string;
  readonly currentPath?: string;
}

export interface IncrementalAgentAttribution {
  readonly agentId: string;
  readonly matches: readonly IncrementalPathMatch[];
}

export interface IncrementalReviewAttribution {
  readonly baseSha: string;
  readonly headSha: string;
  readonly agents: readonly IncrementalAgentAttribution[];
  readonly verifications: readonly { readonly findingId: string; readonly headSha: string }[];
}

export interface IncrementalAttributionOptions {
  readonly maxMatches?: number;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareMatches(a: IncrementalPathMatch, b: IncrementalPathMatch): number {
  return (
    compareText(a.path, b.path) ||
    compareText(a.side, b.side) ||
    compareText(a.currentPath ?? '', b.currentPath ?? '') ||
    compareText(a.previousPath ?? '', b.previousPath ?? '')
  );
}

function resolveMaxMatches(options?: IncrementalAttributionOptions): number {
  if (options === undefined) return MAX_INCREMENTAL_ATTRIBUTION_MATCHES;
  if (!options || typeof options !== 'object') {
    throw new Error('Invalid incremental attribution options');
  }
  const maxMatches = options.maxMatches;
  if (maxMatches === undefined) return MAX_INCREMENTAL_ATTRIBUTION_MATCHES;
  if (
    typeof maxMatches !== 'number' ||
    !Number.isInteger(maxMatches) ||
    maxMatches < 1 ||
    maxMatches > MAX_INCREMENTAL_ATTRIBUTION_MATCHES
  ) {
    throw new Error('Invalid incremental attribution match limit');
  }
  return maxMatches;
}

function snapshotInput(input: IncrementalReviewInput): IncrementalReviewInput {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid incremental review input');
  }
  const baseSha = input.baseSha;
  const headSha = input.headSha;
  const rawChanges = input.changes;
  const rawAgents = input.agents;
  const rawFindings = input.findings;
  if (
    !Array.isArray(rawChanges) ||
    rawChanges.length > MAX_CHANGES ||
    !Array.isArray(rawAgents) ||
    rawAgents.length > MAX_AGENTS ||
    !Array.isArray(rawFindings) ||
    rawFindings.length > MAX_FINDINGS
  ) {
    throw new Error('Invalid incremental review input');
  }

  const changes: { path: string; previousPath?: string }[] = [];
  for (let i = 0; i < rawChanges.length; i++) {
    if (!Object.hasOwn(rawChanges, i)) throw new Error('Invalid incremental review input');
    const change = rawChanges[i];
    if (!change || typeof change !== 'object') throw new Error('Invalid incremental review input');
    const path = change.path;
    const previousPath = change.previousPath;
    changes.push(previousPath !== undefined ? { path, previousPath } : { path });
  }

  const agents: { id: string; paths: string[] }[] = [];
  let scopeCount = 0;
  for (let i = 0; i < rawAgents.length; i++) {
    if (!Object.hasOwn(rawAgents, i)) throw new Error('Invalid incremental review input');
    const agent = rawAgents[i];
    if (!agent || typeof agent !== 'object') throw new Error('Invalid incremental review input');
    const id = agent.id;
    const rawPaths = agent.paths;
    if (!Array.isArray(rawPaths)) throw new Error('Invalid incremental review input');
    scopeCount += rawPaths.length;
    if (scopeCount > MAX_SCOPE_PATHS) throw new Error('Invalid incremental review input');
    const paths: string[] = [];
    for (let j = 0; j < rawPaths.length; j++) {
      if (!Object.hasOwn(rawPaths, j)) throw new Error('Invalid incremental review input');
      paths.push(rawPaths[j]!);
    }
    agents.push({ id, paths });
  }

  const findings: { id: string; status: 'open' | 'closed' }[] = [];
  for (let i = 0; i < rawFindings.length; i++) {
    if (!Object.hasOwn(rawFindings, i)) throw new Error('Invalid incremental review input');
    const finding = rawFindings[i];
    if (!finding || typeof finding !== 'object')
      throw new Error('Invalid incremental review input');
    findings.push({ id: finding.id, status: finding.status });
  }

  return { baseSha, headSha, changes, agents, findings };
}

function indexChangedPaths(
  changes: IncrementalReviewInput['changes'],
): Map<string, IncrementalPathMatch[]> {
  const index = new Map<string, IncrementalPathMatch[]>();
  const addMatch = (key: string, match: IncrementalPathMatch): void => {
    const existing = index.get(key);
    if (existing) {
      existing.push(match);
    } else {
      index.set(key, [match]);
    }
  };

  for (const change of changes) {
    if (change.previousPath !== undefined) {
      addMatch(change.path, {
        path: change.path,
        side: 'current',
        previousPath: change.previousPath,
      });
      addMatch(change.previousPath, {
        path: change.previousPath,
        side: 'old',
        currentPath: change.path,
      });
    } else {
      addMatch(change.path, {
        path: change.path,
        side: 'current',
      });
    }
  }

  return index;
}

/** Explain why `planIncrementalReview` selected each agent without executing or persisting work. */
export function explainIncrementalReview(
  input: IncrementalReviewInput,
  options?: IncrementalAttributionOptions,
): IncrementalReviewAttribution {
  const maxMatches = resolveMaxMatches(options);
  const snapshot = snapshotInput(input);
  const plan = planIncrementalReview(snapshot);
  const changedIndex = indexChangedPaths(snapshot.changes);

  const scopesByAgent = new Map<string, readonly string[]>();
  for (const agent of snapshot.agents) {
    scopesByAgent.set(agent.id, agent.paths);
  }

  let totalMatches = 0;
  const agents: IncrementalAgentAttribution[] = [];
  for (const agentId of plan.agents) {
    const scopePaths = scopesByAgent.get(agentId);
    if (!scopePaths) {
      throw new Error('Incremental review attribution is inconsistent with planner output');
    }
    const matches: IncrementalPathMatch[] = [];
    for (const scopePath of scopePaths) {
      const pathMatches = changedIndex.get(scopePath);
      if (!pathMatches) continue;
      totalMatches += pathMatches.length;
      if (totalMatches > maxMatches) {
        throw new Error('Incremental review attribution exceeds attribution match limit');
      }
      for (const match of pathMatches) {
        matches.push(match);
      }
    }
    if (matches.length === 0) {
      throw new Error('Incremental review attribution is inconsistent with planner output');
    }
    matches.sort(compareMatches);
    agents.push({ agentId, matches });
  }

  return {
    baseSha: plan.baseSha,
    headSha: plan.headSha,
    agents,
    verifications: plan.verifications,
  };
}
