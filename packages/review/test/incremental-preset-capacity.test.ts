import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import type { IncrementalReviewInput } from '../src/incremental-plan.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const MAX_CHANGES = 300;
const MAX_AGENTS = 256;
const MAX_SCOPES = 30_000;
const MAX_FINDINGS = 10_000;

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;

const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';

const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(WorkflowDocumentSchema.parse(value)))
    .digest('hex');

interface VariationOptions {
  baseSha: string;
  headSha: string;
  matchBy: 'path' | 'previousPath';
  reverseAgentOrder: boolean;
  openFindingModulo: number;
}

function buildAtLimitFixture(options: VariationOptions): {
  input: IncrementalReviewInput;
  scopeCount: number;
} {
  const matchedPath = 'src/matched/target.ts';
  const renamedToPath = 'src/matched/target-renamed.ts';

  const changes: { path: string; previousPath?: string }[] = Array.from(
    { length: MAX_CHANGES },
    (_, i) => {
      const id = String(i).padStart(3, '0');
      if (i === MAX_CHANGES - 1) {
        return options.matchBy === 'previousPath'
          ? { path: renamedToPath, previousPath: matchedPath }
          : { path: matchedPath };
      }
      return { path: `src/unmatched/change-${id}.ts` };
    },
  );

  // Distribute exactly 30,000 path scopes across 256 agents:
  // 48 * 118 + 208 * 117 = 5,664 + 24,336 = 30,000.
  const baseScopesPerAgent = Math.floor(MAX_SCOPES / MAX_AGENTS);
  const extraAgents = MAX_SCOPES % MAX_AGENTS;
  let scopeCount = 0;

  const agents = Array.from({ length: MAX_AGENTS }, (_, i) => {
    const labelIndex = options.reverseAgentOrder ? MAX_AGENTS - 1 - i : i;
    const agentId = `agent-${String(labelIndex).padStart(3, '0')}`;
    const count = i < extraAgents ? baseScopesPerAgent + 1 : baseScopesPerAgent;
    const isLastAgent = i === MAX_AGENTS - 1;
    const paths = Array.from({ length: count }, (_, j) => {
      if (isLastAgent && j === count - 1) return matchedPath;
      return `src/scopes/${agentId}/file-${String(j).padStart(3, '0')}.ts`;
    });
    scopeCount += paths.length;
    return { id: agentId, paths };
  });

  const findings = Array.from({ length: MAX_FINDINGS }, (_, i) => {
    const id = `finding-${String(i).padStart(5, '0')}`;
    const isOpen = i === MAX_FINDINGS - 1 || i % options.openFindingModulo === 0;
    return { id, status: isOpen ? ('open' as const) : ('closed' as const) };
  });

  return {
    input: {
      baseSha: options.baseSha,
      headSha: options.headSha,
      changes,
      agents,
      findings,
    },
    scopeCount,
  };
}

function computeExpectedCalls(input: IncrementalReviewInput): {
  specialistRequests: { agentId: string; headSha: string }[];
  verifyRequests: { findingId: string; headSha: string }[];
  closedFindingIds: Set<string>;
} {
  const changedPaths = new Set<string>();
  for (const change of input.changes) {
    changedPaths.add(change.path);
    if (change.previousPath !== undefined) changedPaths.add(change.previousPath);
  }

  const specialistAgentIds = input.agents
    .filter((agent) => agent.paths.some((scopePath) => changedPaths.has(scopePath)))
    .map((agent) => agent.id)
    .sort();

  const openFindingIds = input.findings
    .filter((finding) => finding.status === 'open')
    .map((finding) => finding.id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const closedFindingIds = new Set(
    input.findings.filter((finding) => finding.status === 'closed').map((finding) => finding.id),
  );

  return {
    specialistRequests: specialistAgentIds.map((agentId) => ({
      agentId,
      headSha: input.headSha,
    })),
    verifyRequests: openFindingIds.map((findingId) => ({
      findingId,
      headSha: input.headSha,
    })),
    closedFindingIds,
  };
}

function createRecordingHandlers() {
  const specialistCalls: { agentId: string; headSha: string }[] = [];
  const verifyCalls: { findingId: string; headSha: string }[] = [];
  return {
    specialistCalls,
    verifyCalls,
    handlers: {
      async specialist(request: { agentId: string; headSha: string }) {
        specialistCalls.push({ ...request });
        return { ...request, status: 'completed' as const };
      },
      async verify(request: { findingId: string; headSha: string }) {
        verifyCalls.push({ ...request });
        return { ...request, status: 'open' as const };
      },
    },
  };
}

const atLimitVariations: { name: string; options: VariationOptions }[] = [
  {
    name: 'current path match at end of inventory',
    options: {
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      matchBy: 'path',
      reverseAgentOrder: false,
      openFindingModulo: 5,
    },
  },
  {
    name: 'rename previousPath match with reversed agent ordering',
    options: {
      baseSha: '3'.repeat(64),
      headSha: '4'.repeat(64),
      matchBy: 'previousPath',
      reverseAgentOrder: true,
      openFindingModulo: 7,
    },
  },
];

describe('incremental preset capacity', () => {
  it('validates the pinned smoke workflow document', () => {
    expect(WorkflowDocumentSchema.parse(document)).toEqual(document);
    expect(digest(document)).toBe(pin);
  });

  for (const variation of atLimitVariations) {
    it(`completes at exact admission limits (${variation.name})`, async () => {
      const { input, scopeCount } = buildAtLimitFixture(variation.options);

      expect(input.changes).toHaveLength(MAX_CHANGES);
      expect(input.agents).toHaveLength(MAX_AGENTS);
      expect(scopeCount).toBe(MAX_SCOPES);
      expect(input.findings).toHaveLength(MAX_FINDINGS);
      expect(input.findings[MAX_FINDINGS - 1]?.status).toBe('open');
      expect(input.findings.some((finding) => finding.status === 'closed')).toBe(true);

      const expected = computeExpectedCalls(input);
      expect(expected.specialistRequests).toHaveLength(1);
      expect(expected.verifyRequests.length).toBeGreaterThan(0);
      expect(expected.closedFindingIds.size).toBeGreaterThan(0);

      const { handlers, specialistCalls, verifyCalls } = createRecordingHandlers();
      const result = await runIncrementalWorkflowSmoke(document, pin, input, handlers);

      expect(result.outcome).toBe('completed');
      expect(result.trace).toEqual([
        'start',
        'previous-findings',
        'changed-code-verifier',
        'finish',
      ]);
      expect(result.graph).toEqual({
        ready: [],
        waiting: [],
        prevented: [],
        completed: ['changed-code-verifier', 'finish', 'previous-findings', 'start'],
      });

      expect(specialistCalls).toEqual(expected.specialistRequests);
      expect(verifyCalls).toEqual(expected.verifyRequests);
      expect(specialistCalls.every((call) => call.headSha === input.headSha)).toBe(true);
      expect(verifyCalls.every((call) => call.headSha === input.headSha)).toBe(true);
      expect(verifyCalls.some((call) => expected.closedFindingIds.has(call.findingId))).toBe(false);
      expect(result.verifications).toEqual(
        expected.verifyRequests.map((request) => ({ ...request, status: 'open' as const })),
      );
    });
  }

  const overBoundCases: {
    name: string;
    mutate: (input: IncrementalReviewInput) => IncrementalReviewInput;
  }[] = [
    {
      name: '301 changes (one over change limit)',
      mutate: (input) => ({
        ...input,
        changes: [...input.changes, { path: 'src/unmatched/change-overflow.ts' }],
      }),
    },
    {
      name: '257 agents (one over agent limit)',
      mutate: (input) => ({
        ...input,
        agents: [...input.agents, { id: 'agent-overflow', paths: [] }],
      }),
    },
    {
      name: '30,001 path scopes (one over total scope limit)',
      mutate: (input) => {
        const lastIndex = input.agents.length - 1;
        const lastAgent = input.agents[lastIndex]!;
        return {
          ...input,
          agents: [
            ...input.agents.slice(0, lastIndex),
            { ...lastAgent, paths: [...lastAgent.paths, 'src/scopes/overflow/extra.ts'] },
          ],
        };
      },
    },
    {
      name: '10,001 findings (one over finding limit)',
      mutate: (input) => ({
        ...input,
        findings: [...input.findings, { id: 'finding-overflow', status: 'open' as const }],
      }),
    },
  ];

  for (const overBound of overBoundCases) {
    it(`fails planning with zero handler calls at ${overBound.name}`, async () => {
      const { input } = buildAtLimitFixture(atLimitVariations[0]!.options);
      const exceededInput = overBound.mutate(input);
      const { handlers, specialistCalls, verifyCalls } = createRecordingHandlers();

      const result = await runIncrementalWorkflowSmoke(document, pin, exceededInput, handlers);

      expect(result.outcome).toBe('failed');
      expect(result.trace).toEqual(['start', 'previous-findings']);
      expect(result.plan).toBeUndefined();
      expect(result.verifications).toEqual([]);
      expect(result.graph).toEqual({
        ready: [],
        waiting: [],
        prevented: ['changed-code-verifier', 'finish'],
        completed: ['previous-findings', 'start'],
      });
      expect(specialistCalls).toHaveLength(0);
      expect(verifyCalls).toHaveLength(0);
    });
  }
});
