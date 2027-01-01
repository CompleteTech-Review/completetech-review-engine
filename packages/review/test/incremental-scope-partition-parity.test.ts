import { describe, expect, it } from 'vitest';
import {
  explainIncrementalReview,
  type IncrementalAgentAttribution,
  type IncrementalPathMatch,
} from '../src/incremental-path-attribution.js';
import { planIncrementalReview, type IncrementalReviewInput } from '../src/incremental-plan.js';

type Change = IncrementalReviewInput['changes'][number];
type Agent = IncrementalReviewInput['agents'][number];
type Finding = IncrementalReviewInput['findings'][number];

interface ShaPair {
  readonly label: 'sha1' | 'sha256';
  readonly baseSha: string;
  readonly headSha: string;
}

const SHA_PAIRS: readonly ShaPair[] = [
  {
    label: 'sha1',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
  },
  {
    label: 'sha256',
    baseSha: '1'.repeat(64),
    headSha: '2'.repeat(64),
  },
];

// Includes case-sensitive siblings ('a.ts' vs 'A.ts') plus two disjoint paths.
const CHANGE_SETS: readonly { readonly name: string; readonly changes: readonly Change[] }[] = [
  { name: 'empty', changes: [] },
  { name: 'plain-lower', changes: [{ path: 'a.ts' }] },
  { name: 'plain-upper', changes: [{ path: 'A.ts' }] },
  { name: 'plain-both-cases', changes: [{ path: 'a.ts' }, { path: 'A.ts' }] },
  { name: 'rename-a-to-b', changes: [{ path: 'b.ts', previousPath: 'a.ts' }] },
  { name: 'rename-case-only', changes: [{ path: 'a.ts', previousPath: 'A.ts' }] },
  {
    name: 'rename-reuse',
    changes: [
      { path: 'b.ts', previousPath: 'a.ts' },
      { path: 'a.ts', previousPath: 'c.ts' },
    ],
  },
  {
    name: 'rename-swap',
    changes: [
      { path: 'b.ts', previousPath: 'a.ts' },
      { path: 'a.ts', previousPath: 'b.ts' },
    ],
  },
  {
    name: 'rename-shared-old',
    changes: [
      { path: 'b.ts', previousPath: 'a.ts' },
      { path: 'c.ts', previousPath: 'a.ts' },
    ],
  },
  {
    name: 'rename-and-disjoint',
    changes: [{ path: 'b.ts', previousPath: 'a.ts' }, { path: 'c.ts' }],
  },
];

// Unsorted agent IDs exercise deterministic ordering alongside disjoint and overlapping scopes.
const AGENT_INVENTORIES: readonly { readonly name: string; readonly agents: readonly Agent[] }[] = [
  {
    name: 'all-empty',
    agents: [
      { id: 'z-agent', paths: [] },
      { id: 'a-agent', paths: [] },
      { id: 'm-agent', paths: [] },
    ],
  },
  {
    name: 'disjoint-singletons',
    agents: [
      { id: 'z-agent', paths: ['a.ts'] },
      { id: 'a-agent', paths: ['b.ts'] },
      { id: 'm-agent', paths: ['c.ts'] },
    ],
  },
  {
    name: 'case-sensitive-disjoint',
    agents: [
      { id: 'z-agent', paths: ['a.ts'] },
      { id: 'a-agent', paths: ['A.ts'] },
      { id: 'm-agent', paths: ['b.ts'] },
    ],
  },
  {
    name: 'pairwise-overlapping',
    agents: [
      { id: 'z-agent', paths: ['a.ts', 'b.ts'] },
      { id: 'a-agent', paths: ['b.ts', 'c.ts'] },
      { id: 'm-agent', paths: ['c.ts', 'a.ts'] },
    ],
  },
  {
    name: 'case-overlapping-and-split',
    agents: [
      { id: 'z-agent', paths: ['a.ts', 'A.ts'] },
      { id: 'a-agent', paths: ['a.ts'] },
      { id: 'm-agent', paths: ['A.ts'] },
    ],
  },
  {
    name: 'duplicate-shared-scope',
    agents: [
      { id: 'z-agent', paths: ['a.ts', 'b.ts', 'c.ts'] },
      { id: 'a-agent', paths: ['a.ts', 'b.ts', 'c.ts'] },
      { id: 'm-agent', paths: ['A.ts'] },
    ],
  },
  {
    name: 'full-empty-single',
    agents: [
      { id: 'z-agent', paths: ['a.ts', 'A.ts', 'b.ts', 'c.ts'] },
      { id: 'a-agent', paths: [] },
      { id: 'm-agent', paths: ['b.ts'] },
    ],
  },
  {
    name: 'mixed-overlap-and-disjoint',
    agents: [
      { id: 'z-agent', paths: ['b.ts'] },
      { id: 'a-agent', paths: ['a.ts', 'c.ts'] },
      { id: 'm-agent', paths: ['a.ts', 'b.ts', 'A.ts'] },
    ],
  },
];

// Unsorted finding IDs covering empty, closed-only, open-only, and mixed states.
const FINDING_SETS: readonly { readonly name: string; readonly findings: readonly Finding[] }[] = [
  { name: 'none', findings: [] },
  { name: 'closed-only', findings: [{ id: 'f-1', status: 'closed' }] },
  { name: 'open-only', findings: [{ id: 'f-1', status: 'open' }] },
  {
    name: 'open-then-closed',
    findings: [
      { id: 'f-2', status: 'open' },
      { id: 'f-1', status: 'closed' },
    ],
  },
  {
    name: 'closed-then-open',
    findings: [
      { id: 'f-2', status: 'closed' },
      { id: 'f-1', status: 'open' },
    ],
  },
  {
    name: 'both-open',
    findings: [
      { id: 'f-2', status: 'open' },
      { id: 'f-1', status: 'open' },
    ],
  },
];

function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortMatches(matches: IncrementalPathMatch[]): IncrementalPathMatch[] {
  return [...matches].sort(
    (a, b) =>
      codeUnitCompare(a.path, b.path) ||
      codeUnitCompare(a.side, b.side) ||
      codeUnitCompare(a.currentPath ?? '', b.currentPath ?? '') ||
      codeUnitCompare(a.previousPath ?? '', b.previousPath ?? ''),
  );
}

/**
 * Independent set-intersection oracle that does not call or share helpers with
 * planIncrementalReview or explainIncrementalReview.
 */
function oracleIncrementalReview(input: IncrementalReviewInput): {
  baseSha: string;
  headSha: string;
  agents: string[];
  attributions: IncrementalAgentAttribution[];
  verifications: { findingId: string; headSha: string }[];
} {
  const changedPaths = new Set<string>();
  for (const change of input.changes) {
    changedPaths.add(change.path);
    if (change.previousPath !== undefined) {
      changedPaths.add(change.previousPath);
    }
  }

  const selectedAgents: string[] = [];
  const attributions: IncrementalAgentAttribution[] = [];

  for (const agent of input.agents) {
    const scope = new Set(agent.paths);
    const intersection = new Set<string>();
    for (const p of scope) {
      if (changedPaths.has(p)) {
        intersection.add(p);
      }
    }

    if (intersection.size > 0) {
      selectedAgents.push(agent.id);
      const matches: IncrementalPathMatch[] = [];
      for (const p of intersection) {
        for (const change of input.changes) {
          if (change.path === p) {
            matches.push(
              change.previousPath !== undefined
                ? { path: p, side: 'current', previousPath: change.previousPath }
                : { path: p, side: 'current' },
            );
          }
          if (change.previousPath === p) {
            matches.push({ path: p, side: 'old', currentPath: change.path });
          }
        }
      }
      attributions.push({
        agentId: agent.id,
        matches: sortMatches(matches),
      });
    }
  }

  selectedAgents.sort(codeUnitCompare);
  attributions.sort((a, b) => codeUnitCompare(a.agentId, b.agentId));

  const verifications = input.findings
    .filter((finding) => finding.status === 'open')
    .map((finding) => ({ findingId: finding.id, headSha: input.headSha }))
    .sort((a, b) => codeUnitCompare(a.findingId, b.findingId));

  return {
    baseSha: input.baseSha,
    headSha: input.headSha,
    agents: selectedAgents,
    attributions,
    verifications,
  };
}

function partitionSchemes(agents: readonly Agent[]): readonly (readonly (readonly Agent[])[])[] {
  const [a0, a1, a2] = agents;
  if (!a0 || !a1 || !a2) return [agents.map((agent) => [agent])];
  return [
    [[a0], [a1], [a2]],
    [[a0, a1], [a2]],
    [[a0], [a1, a2]],
    [[a0, a2], [a1]],
  ];
}

describe('incremental scope and partition parity', () => {
  it('matches the independent set-intersection oracle and preserves parity across agent partitions', () => {
    let caseCount = 0;

    for (const sha of SHA_PAIRS) {
      for (const changeSet of CHANGE_SETS) {
        for (const inventory of AGENT_INVENTORIES) {
          for (const findingSet of FINDING_SETS) {
            caseCount += 1;
            const context = `${sha.label} | changes=${changeSet.name} | agents=${inventory.name} | findings=${findingSet.name}`;
            const input: IncrementalReviewInput = {
              baseSha: sha.baseSha,
              headSha: sha.headSha,
              changes: changeSet.changes,
              agents: inventory.agents,
              findings: findingSet.findings,
            };

            const expected = oracleIncrementalReview(input);
            const fullPlan = planIncrementalReview(input);
            const fullAttribution = explainIncrementalReview(input);

            expect(fullPlan, context).toEqual({
              baseSha: expected.baseSha,
              headSha: expected.headSha,
              agents: expected.agents,
              verifications: expected.verifications,
            });
            expect(fullAttribution, context).toEqual({
              baseSha: expected.baseSha,
              headSha: expected.headSha,
              agents: expected.attributions,
              verifications: expected.verifications,
            });

            // Empty agent partition must still verify every open finding at the new head.
            const emptyPartitionInput: IncrementalReviewInput = { ...input, agents: [] };
            const emptyPlan = planIncrementalReview(emptyPartitionInput);
            const emptyAttribution = explainIncrementalReview(emptyPartitionInput);
            expect(emptyPlan, `${context} | empty-partition plan`).toEqual({
              baseSha: sha.baseSha,
              headSha: sha.headSha,
              agents: [],
              verifications: expected.verifications,
            });
            expect(emptyAttribution, `${context} | empty-partition attribution`).toEqual({
              baseSha: sha.baseSha,
              headSha: sha.headSha,
              agents: [],
              verifications: expected.verifications,
            });

            // Every non-empty partition scheme must recombine to the exact full result.
            for (const partitions of partitionSchemes(inventory.agents)) {
              const combinedPlanAgents: string[] = [];
              const combinedAttributions: IncrementalAgentAttribution[] = [];

              for (const part of partitions) {
                const partInput: IncrementalReviewInput = { ...input, agents: part };
                const partPlan = planIncrementalReview(partInput);
                const partAttribution = explainIncrementalReview(partInput);

                expect(partPlan.baseSha, context).toBe(sha.baseSha);
                expect(partPlan.headSha, context).toBe(sha.headSha);
                expect(partAttribution.baseSha, context).toBe(sha.baseSha);
                expect(partAttribution.headSha, context).toBe(sha.headSha);

                // Finding verification is independent of partition size and agent overlap.
                expect(partPlan.verifications, context).toEqual(expected.verifications);
                expect(partAttribution.verifications, context).toEqual(expected.verifications);
                for (const verification of partPlan.verifications) {
                  expect(verification.headSha, context).toBe(sha.headSha);
                }

                combinedPlanAgents.push(...partPlan.agents);
                combinedAttributions.push(...partAttribution.agents);
              }

              expect(new Set(combinedPlanAgents).size, context).toBe(combinedPlanAgents.length);
              combinedPlanAgents.sort(codeUnitCompare);
              combinedAttributions.sort((a, b) => codeUnitCompare(a.agentId, b.agentId));

              expect(combinedPlanAgents, context).toEqual(fullPlan.agents);
              expect(combinedAttributions, context).toEqual(fullAttribution.agents);
            }
          }
        }
      }
    }

    expect(caseCount).toBe(
      SHA_PAIRS.length * CHANGE_SETS.length * AGENT_INVENTORIES.length * FINDING_SETS.length,
    );
  });

  it('produces identical membership and explanations regardless of input ordering', () => {
    for (const sha of SHA_PAIRS) {
      const input: IncrementalReviewInput = {
        baseSha: sha.baseSha,
        headSha: sha.headSha,
        changes: [
          { path: 'b.ts', previousPath: 'a.ts' },
          { path: 'a.ts', previousPath: 'c.ts' },
          { path: 'A.ts' },
        ],
        agents: [
          { id: 'watch-a', paths: ['a.ts', 'b.ts'] },
          { id: 'watch-upper', paths: ['A.ts'] },
          { id: 'watch-c', paths: ['c.ts'] },
          { id: 'watch-none', paths: ['d.ts'] },
        ],
        findings: [
          { id: 'f-open-b', status: 'open' },
          { id: 'f-closed', status: 'closed' },
          { id: 'f-open-a', status: 'open' },
        ],
      };

      const reversed: IncrementalReviewInput = {
        baseSha: sha.baseSha,
        headSha: sha.headSha,
        changes: [...input.changes].reverse(),
        agents: [...input.agents].reverse().map((agent) => ({
          id: agent.id,
          paths: [...agent.paths].reverse(),
        })),
        findings: [...input.findings].reverse(),
      };

      const expected = oracleIncrementalReview(input);
      expect(planIncrementalReview(reversed)).toEqual(planIncrementalReview(input));
      expect(explainIncrementalReview(reversed)).toEqual(explainIncrementalReview(input));
      expect(planIncrementalReview(reversed).agents).toEqual(expected.agents);
      expect(explainIncrementalReview(reversed).agents).toEqual(expected.attributions);
      expect(planIncrementalReview(reversed).verifications).toEqual(expected.verifications);
    }
  });
});
