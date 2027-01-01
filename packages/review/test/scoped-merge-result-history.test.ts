import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import {
  createMergeGroupScopedExecution,
  type MergeGroupSpecialist,
  type MergeGroupSpecialistReceipt,
} from '../src/merge-group-scoped-execution.js';
import {
  projectResultHistory,
  type HistoricalResult,
  type ResultOutcome,
} from '../src/result-history.js';

const prHead = 'a'.repeat(40);
const prTree = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const groupHead = 'd'.repeat(40);
const groupTree = 'e'.repeat(40);
const digest = '2'.repeat(64);
const inputs = {
  baseSha,
  effectivePolicyDigest: '3'.repeat(64),
  reviewInputsDigest: '4'.repeat(64),
};

const selectedRoster = ['alpha-deps', 'beta-deps'] as const;
const unrelatedAgents = ['unrelated-api', 'unrelated-docs'] as const;

const allAgents = [
  { id: 'unrelated-docs', paths: ['docs/guide.md'] },
  { id: 'beta-deps', paths: ['deps/new-manifest.json'] },
  { id: 'unrelated-api', paths: ['src/api.ts'] },
  { id: 'alpha-deps', paths: ['deps/old-manifest.json'] },
];

const delivery = {
  action: 'checks_requested' as const,
  installationId: 1,
  repositoryId: 2,
  headSha: groupHead,
};

function comparison() {
  return {
    baseSha,
    headSha: groupHead,
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupTreeSha: groupTree,
    changes: [{ path: 'deps/new-manifest.json', previousPath: 'deps/old-manifest.json' }],
    agents: allAgents,
    reviewedContextDigest: digest,
    groupContextDigest: digest,
  };
}

function source(conclusion: 'success' | 'failure' = 'success') {
  return {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId: 'run-pr-original',
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupHeadSha: groupHead,
    mergeGroupTreeSha: groupTree,
    reviewedInputs: inputs,
    mergeGroupInputs: inputs,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: prHead,
      status: 'completed' as const,
      conclusion,
      output: { title: 'Review', summary: 'Previous PR result', text: 'Details' },
    },
  };
}

function makeWriter(): CheckRunWriter {
  let current: CheckRunRecord;
  return {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 10,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
    ),
    get: vi.fn(async () => current),
    update: vi.fn(
      async (_id, request) =>
        (current = {
          ...current,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        }),
    ),
  };
}

function prRowsWith(alphaOutcome: ResultOutcome): HistoricalResult[] {
  return [
    { id: 'pr-alpha', agentId: 'alpha-deps', headSha: prHead, outcome: alphaOutcome },
    { id: 'pr-beta', agentId: 'beta-deps', headSha: prHead, outcome: 'non_blocking' },
    { id: 'pr-docs', agentId: 'unrelated-docs', headSha: prHead, outcome: 'non_blocking' },
    { id: 'pr-api', agentId: 'unrelated-api', headSha: prHead, outcome: 'non_blocking' },
  ];
}

function projectFromScopedRun(
  completed: readonly MergeGroupSpecialistReceipt[],
  targetHead: string,
  originalPrRows: readonly HistoricalResult[],
  substantiveInventory: ReadonlyMap<string, ResultOutcome>,
) {
  const currentRows: HistoricalResult[] = [];
  for (const receipt of completed) {
    if (receipt.headSha !== targetHead) continue;
    const outcome = substantiveInventory.get(`${receipt.headSha}:${receipt.agentId}`);
    if (!outcome) {
      throw new Error(`Missing synthetic outcome for ${receipt.headSha}:${receipt.agentId}`);
    }
    currentRows.push({
      id: `mg-${receipt.agentId}`,
      agentId: receipt.agentId,
      headSha: receipt.headSha,
      outcome,
    });
  }
  return projectResultHistory({
    headSha: targetHead,
    requiredAgents: selectedRoster,
    results: [...originalPrRows, ...currentRows],
  });
}

function expectNoUnrelatedDispatchOrWrite(dispatched: readonly string[], writer: CheckRunWriter) {
  for (const agentId of unrelatedAgents) {
    expect(dispatched).not.toContain(agentId);
  }
  expect(writer.create).not.toHaveBeenCalled();
  expect(writer.get).not.toHaveBeenCalled();
  expect(writer.update).not.toHaveBeenCalled();
}

describe('scoped merge-group rerun with result history projection', () => {
  it('stays incomplete on partial cancellation while old PR successes remain visible as stale', async () => {
    const writer = makeWriter();
    const controller = new AbortController();
    const dispatched: string[] = [];
    const inventory = new Map<string, ResultOutcome>([
      [`${groupHead}:alpha-deps`, 'non_blocking'],
      [`${groupHead}:beta-deps`, 'non_blocking'],
    ]);
    const specialist: MergeGroupSpecialist = vi.fn(async ({ agentId, headSha }) => {
      dispatched.push(agentId);
      if (agentId === 'beta-deps') {
        controller.abort();
      }
      return { agentId, headSha };
    });

    const execute = createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist);
    const run = await execute(comparison(), delivery, source('success'), controller.signal);

    expect(run).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'alpha-deps', headSha: groupHead }],
      unfinished: [{ agentId: 'beta-deps', reason: 'cancelled' }],
    });
    expect(dispatched).toEqual(['alpha-deps', 'beta-deps']);
    expectNoUnrelatedDispatchOrWrite(dispatched, writer);

    const originalPrRows = prRowsWith('non_blocking');
    if (run.kind !== 'scoped') throw new Error('expected scoped result');
    const projected = projectFromScopedRun(run.completed, groupHead, originalPrRows, inventory);

    expect(projected.conclusion).toBe('incomplete');
    expect(projected.history.slice(0, originalPrRows.length)).toEqual(
      originalPrRows.map((row) => ({ ...row, stale: true })),
    );
    expect(projected.history.slice(originalPrRows.length)).toEqual([
      {
        id: 'mg-alpha-deps',
        agentId: 'alpha-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
    ]);
  });

  it('stays incomplete on a mismatched receipt and does not reuse old PR successes', async () => {
    const writer = makeWriter();
    const dispatched: string[] = [];
    const inventory = new Map<string, ResultOutcome>([
      [`${groupHead}:alpha-deps`, 'non_blocking'],
      [`${groupHead}:beta-deps`, 'non_blocking'],
    ]);
    const specialist: MergeGroupSpecialist = vi.fn(async ({ agentId, headSha }) => {
      dispatched.push(agentId);
      if (agentId === 'beta-deps') {
        // Receipt bound to the old PR head instead of the merge-group head.
        return { agentId, headSha: prHead };
      }
      return { agentId, headSha };
    });

    const execute = createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist);
    const run = await execute(comparison(), delivery, source('success'));

    expect(run).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'alpha-deps', headSha: groupHead }],
      unfinished: [{ agentId: 'beta-deps', reason: 'mismatched_receipt' }],
    });
    expect(dispatched).toEqual(['alpha-deps', 'beta-deps']);
    expectNoUnrelatedDispatchOrWrite(dispatched, writer);

    const originalPrRows = prRowsWith('non_blocking');
    if (run.kind !== 'scoped') throw new Error('expected scoped result');
    const projected = projectFromScopedRun(run.completed, groupHead, originalPrRows, inventory);

    expect(projected.conclusion).toBe('incomplete');
    expect(projected.history.filter((row) => row.headSha === prHead)).toEqual(
      originalPrRows.map((row) => ({ ...row, stale: true })),
    );
    expect(projected.history.filter((row) => !row.stale)).toEqual([
      {
        id: 'mg-alpha-deps',
        agentId: 'alpha-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
    ]);
  });

  it('stays incomplete when one specialist fails while the remaining selected specialist runs', async () => {
    const writer = makeWriter();
    const dispatched: string[] = [];
    const inventory = new Map<string, ResultOutcome>([
      [`${groupHead}:alpha-deps`, 'non_blocking'],
      [`${groupHead}:beta-deps`, 'non_blocking'],
    ]);
    const specialist: MergeGroupSpecialist = vi.fn(async ({ agentId, headSha }) => {
      dispatched.push(agentId);
      if (agentId === 'alpha-deps') {
        throw new Error('specialist failure');
      }
      return { agentId, headSha };
    });

    const execute = createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist);
    const run = await execute(comparison(), delivery, source('success'));

    expect(run).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'beta-deps', headSha: groupHead }],
      unfinished: [{ agentId: 'alpha-deps', reason: 'failed' }],
    });
    expect(dispatched).toEqual(['alpha-deps', 'beta-deps']);
    expectNoUnrelatedDispatchOrWrite(dispatched, writer);

    const originalPrRows = prRowsWith('non_blocking');
    if (run.kind !== 'scoped') throw new Error('expected scoped result');
    const projected = projectFromScopedRun(run.completed, groupHead, originalPrRows, inventory);

    expect(projected.conclusion).toBe('incomplete');
    expect(projected.history.find((row) => row.id === 'pr-alpha')).toMatchObject({
      outcome: 'non_blocking',
      stale: true,
    });
    expect(projected.history.filter((row) => !row.stale)).toEqual([
      {
        id: 'mg-beta-deps',
        agentId: 'beta-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
    ]);
  });

  it('reports blocking when both selected specialists complete and the independent inventory has a blocker', async () => {
    const writer = makeWriter();
    const dispatched: string[] = [];
    const inventory = new Map<string, ResultOutcome>([
      [`${groupHead}:alpha-deps`, 'blocking'],
      [`${groupHead}:beta-deps`, 'non_blocking'],
    ]);
    const specialist: MergeGroupSpecialist = vi.fn(async ({ agentId, headSha }) => {
      dispatched.push(agentId);
      return { agentId, headSha };
    });

    const execute = createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist);
    const run = await execute(comparison(), delivery, source('success'));

    expect(run).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'alpha-deps', headSha: groupHead },
        { agentId: 'beta-deps', headSha: groupHead },
      ],
      unfinished: [],
    });
    expect(dispatched).toEqual(['alpha-deps', 'beta-deps']);
    expectNoUnrelatedDispatchOrWrite(dispatched, writer);

    const originalPrRows = prRowsWith('non_blocking');
    if (run.kind !== 'scoped') throw new Error('expected scoped result');
    const projected = projectFromScopedRun(run.completed, groupHead, originalPrRows, inventory);

    expect(projected.conclusion).toBe('blocking');
    expect(projected.history.filter((row) => row.headSha === prHead)).toEqual(
      originalPrRows.map((row) => ({ ...row, stale: true })),
    );
    expect(projected.history.filter((row) => !row.stale)).toEqual([
      {
        id: 'mg-alpha-deps',
        agentId: 'alpha-deps',
        headSha: groupHead,
        outcome: 'blocking',
        stale: false,
      },
      {
        id: 'mg-beta-deps',
        agentId: 'beta-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
    ]);
  });

  it('keeps an old PR blocker visible as stale without overriding a complete clean merge group', async () => {
    const writer = makeWriter();
    const dispatched: string[] = [];
    const inventory = new Map<string, ResultOutcome>([
      [`${groupHead}:alpha-deps`, 'non_blocking'],
      [`${groupHead}:beta-deps`, 'non_blocking'],
    ]);
    const specialist: MergeGroupSpecialist = vi.fn(async ({ agentId, headSha }) => {
      dispatched.push(agentId);
      return { agentId, headSha };
    });

    const execute = createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist);
    const run = await execute(comparison(), delivery, source('failure'));

    expect(run).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'alpha-deps', headSha: groupHead },
        { agentId: 'beta-deps', headSha: groupHead },
      ],
      unfinished: [],
    });
    expect(dispatched).toEqual(['alpha-deps', 'beta-deps']);
    expectNoUnrelatedDispatchOrWrite(dispatched, writer);

    const originalPrRows = prRowsWith('blocking');
    if (run.kind !== 'scoped') throw new Error('expected scoped result');
    const projected = projectFromScopedRun(run.completed, groupHead, originalPrRows, inventory);

    expect(projected.conclusion).toBe('non_blocking');
    expect(projected.history.find((row) => row.id === 'pr-alpha')).toEqual({
      id: 'pr-alpha',
      agentId: 'alpha-deps',
      headSha: prHead,
      outcome: 'blocking',
      stale: true,
    });
    expect(projected.history.filter((row) => !row.stale)).toEqual([
      {
        id: 'mg-alpha-deps',
        agentId: 'alpha-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
      {
        id: 'mg-beta-deps',
        agentId: 'beta-deps',
        headSha: groupHead,
        outcome: 'non_blocking',
        stale: false,
      },
    ]);
  });
});
