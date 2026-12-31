import { readFileSync } from 'node:fs';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import type { IncrementalReviewInput } from '../src/incremental-plan.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
      'utf8',
    ),
  ),
);
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';

// Finding paths belong to the caller. Only IDs and states reach the planner.
const authFinding = { id: 'auth-check', path: 'src/auth.ts', status: 'open' } as const;
const billingPath = 'src/billing.ts';
const inventory = [
  { id: 'access-check', path: authFinding.path, status: 'open' },
  { id: 'prior', path: billingPath, status: 'closed' },
  { id: 'billing-check', path: billingPath, status: 'open' },
  authFinding,
] as const;
const earlier = {
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  changes: [{ path: authFinding.path }],
  agents: [
    { id: 'tests', paths: [authFinding.path, billingPath] },
    { id: 'auth', paths: [authFinding.path] },
    { id: 'security', paths: [authFinding.path, billingPath] },
    { id: 'billing', paths: [billingPath] },
  ],
  findings: inventory.map(({ id, status }) => ({ id, status })),
};
const newer = {
  ...earlier,
  baseSha: earlier.headSha,
  headSha: 'c'.repeat(40),
  changes: [{ path: billingPath }],
};

type Fault = 'none' | 'other head' | 'specialist rejection';
type Call = { agentId: string; headSha: string } | { findingId: string; headSha: string };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function run(
  input: IncrementalReviewInput,
  fault: Fault,
  calls: Call[] = [],
  pause?: () => Promise<void>,
) {
  const isEarlier = input.headSha === earlier.headSha;
  const result = await runIncrementalWorkflowSmoke(document, pin, structuredClone(input), {
    async specialist(request) {
      calls.push({ ...request });
      if (fault === 'specialist rejection' && request.agentId === 'security') {
        await pause?.();
        throw new Error('Specialist unavailable');
      }
      return { ...request, status: 'completed' };
    },
    async verify(request) {
      calls.push({ ...request });
      const heldFinding = request.findingId === authFinding.id;
      if (heldFinding) await pause?.();
      const otherHead = isEarlier ? newer.headSha : earlier.headSha;
      const headSha = heldFinding && fault === 'other head' ? otherHead : request.headSha;
      const closed =
        headSha === earlier.headSha
          ? request.findingId !== 'billing-check'
          : request.findingId === 'billing-check';
      return { ...request, headSha, status: closed ? 'closed' : 'open' };
    },
  });
  return { calls, result };
}

async function isolated(input: IncrementalReviewInput, fault: Fault) {
  const snapshot = structuredClone(await run(input, fault));
  const { baseSha, headSha } = input;
  const isEarlier = headSha === earlier.headSha;
  const agents = [isEarlier ? 'auth' : 'billing', 'security', 'tests'];
  const requests = ['access-check', 'auth-check', 'billing-check'].map((findingId) => ({
    findingId,
    headSha,
  }));
  const specialists = agents.map((agentId) => ({ agentId, headSha }));
  const { calls, result } = snapshot;
  expect(result.plan).toStrictEqual({ baseSha, headSha, agents, verifications: requests });
  if (fault === 'specialist rejection') {
    expect(calls).toStrictEqual(specialists.slice(0, 2));
  } else {
    const verified = fault === 'other head' ? requests.slice(0, 2) : requests;
    expect(calls).toStrictEqual([...specialists, ...verified]);
  }

  const success = fault === 'none';
  const ledger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest: pin,
    records: [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'previous-findings', status: 'succeeded' },
      { nodeId: 'changed-code-verifier', status: success ? 'succeeded' : 'failed' },
    ],
  };
  if (success) ledger.records.push({ nodeId: 'finish', status: 'succeeded' });
  expect(result.trace).toStrictEqual(ledger.records.map(({ nodeId }) => nodeId));
  expect(result.graph).toStrictEqual(replayWorkflowGraph(document, pin, ledger));
  expect(result.graph.prevented).toStrictEqual(success ? [] : ['finish']);
  expect(result.outcome).toBe(success ? 'completed' : 'failed');
  expect(result.verifications).toStrictEqual(
    success
      ? [
          { findingId: 'access-check', headSha, status: isEarlier ? 'closed' : 'open' },
          { findingId: 'auth-check', headSha, status: isEarlier ? 'closed' : 'open' },
          { findingId: 'billing-check', headSha, status: isEarlier ? 'open' : 'closed' },
        ]
      : [],
  );
  return snapshot;
}

describe('overlapping incremental workflow heads', () => {
  it.each([
    ['keeps the out-of-scope auth finding open despite a late closure', 'none', 'none'],
    [
      'discards a prior closure when the earlier run receives the newer answer',
      'other head',
      'none',
    ],
    [
      'rejects the earlier head on the newer run while the earlier verifier waits',
      'none',
      'other head',
    ],
    ['contains a late shared specialist rejection', 'specialist rejection', 'none'],
  ] as const)('%s', async (_scenario, earlierFault, newerFault) => {
    const expectedEarlier = await isolated(earlier, earlierFault);
    const expectedNewer = await isolated(newer, newerFault);

    const entered = deferred();
    const release = deferred();
    let settled = false;
    const earlierCalls: Call[] = [];
    const pending = run(earlier, earlierFault, earlierCalls, () => {
      entered.resolve();
      return release.promise;
    }).then((observation) => {
      settled = true;
      return observation;
    });

    // Fail immediately if the earlier run skips the held request.
    await expect(Promise.race([entered.promise, pending])).resolves.toBeUndefined();
    const heldCalls = expectedEarlier.calls.slice(
      0,
      earlierFault === 'specialist rejection' ? 2 : 5,
    );
    expect(earlierCalls).toStrictEqual(heldCalls);
    const latest = await run(newer, newerFault);
    expect(settled).toBe(false);
    expect(earlierCalls).toStrictEqual(heldCalls);
    expect(latest).toStrictEqual(expectedNewer);

    release.resolve();
    expect(await pending).toStrictEqual(expectedEarlier);
    expect(latest).toStrictEqual(expectedNewer);
  });
});
