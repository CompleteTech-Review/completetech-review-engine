import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WorkflowDocumentSchema, type WorkflowDocument } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { runBalancedWorkflowSmoke, type BalancedFixture } from '../src/balanced-workflow-smoke.js';

const rawBalancedDocument: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-balanced-v1.json', import.meta.url),
    'utf8',
  ),
);

const sharedDocument: WorkflowDocument = WorkflowDocumentSchema.parse(rawBalancedDocument);
const initialDocumentSnapshot: WorkflowDocument = structuredClone(sharedDocument);

const behavioralCorpus = {
  id: 'behavioral-lazy-loader',
  fixture: {
    revision: 'behavioral-intake-v1',
    diff: readFileSync(
      new URL('../../../fixtures/evaluation/behavioral-v1/change.diff', import.meta.url),
      'utf8',
    ),
  },
  standardOutput: 'behavioral-lazy-loader: standard output',
  verificationOutput: 'behavioral-lazy-loader: verification output',
} as const;

const markdownCorpus = {
  id: 'markdown-list-spacing',
  fixture: {
    revision: 'markdown-intake-v1',
    diff: readFileSync(
      new URL('../../../fixtures/evaluation/markdown-v1/change.diff', import.meta.url),
      'utf8',
    ),
  },
  standardOutput: 'markdown-list-spacing: standard output',
  verificationOutput: 'markdown-list-spacing: verification output',
} as const;

interface CorpusBranch {
  readonly id: string;
  readonly fixture: BalancedFixture;
  readonly standardOutput: string;
  readonly verificationOutput: string;
}

interface RecordedCall {
  readonly stage: 'standard' | 'decide' | 'verify';
  readonly fixture: BalancedFixture;
  readonly standardResult?: string;
}

type DecisionBehavior = boolean | 'reject';
type VerificationBehavior = 'succeed' | 'reject';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function digestGraph(graph: WorkflowDocument): string {
  return createHash('sha256').update(JSON.stringify(graph)).digest('hex');
}

const fullGraphDigest = digestGraph(sharedDocument);
const bypassGraph = WorkflowDocumentSchema.parse({
  ...sharedDocument,
  nodes: sharedDocument.nodes
    .filter((node) => node.id !== 'verify')
    .map((node) => (node.id === 'finish' ? { ...node, dependsOn: ['standard'] } : node)),
});
const bypassGraphDigest = digestGraph(bypassGraph);

async function runIsolated(
  document: WorkflowDocument,
  branch: CorpusBranch,
  decision: DecisionBehavior,
  verification: VerificationBehavior = 'succeed',
) {
  const seen: RecordedCall[] = [];
  const verificationSpy = vi.fn(
    async (input: { fixture: BalancedFixture; nodeId: 'verify'; standardResult: string }) => {
      seen.push({
        stage: 'verify',
        fixture: { ...input.fixture },
        standardResult: input.standardResult,
      });
      if (verification === 'reject') {
        throw new Error(`synthetic verifier rejected: ${branch.id}`);
      }
      return branch.verificationOutput;
    },
  );
  const result = await runBalancedWorkflowSmoke(document, branch.fixture, {
    standard: async (input) => {
      seen.push({ stage: 'standard', fixture: { ...input.fixture } });
      return branch.standardOutput;
    },
    decide: async (input) => {
      seen.push({
        stage: 'decide',
        fixture: { ...input.fixture },
        standardResult: input.standardResult,
      });
      if (decision === 'reject') {
        throw new Error(`synthetic decision failed: ${branch.id}`);
      }
      return decision;
    },
    verification: verificationSpy,
  });
  return { result, seen, verificationCalls: verificationSpy.mock.calls.length };
}

function expectBranchCalls(
  seen: RecordedCall[],
  branch: CorpusBranch,
  expectVerify: boolean,
): void {
  const expected: RecordedCall[] = [
    { stage: 'standard', fixture: branch.fixture },
    {
      stage: 'decide',
      fixture: branch.fixture,
      standardResult: branch.standardOutput,
    },
  ];
  if (expectVerify) {
    expected.push({
      stage: 'verify',
      fixture: branch.fixture,
      standardResult: branch.standardOutput,
    });
  }
  expect(seen).toEqual(expected);
}

describe('balanced branch concurrency isolation', () => {
  it('uses distinct corpus fixtures and produces distinct full and bypass graph digests', () => {
    expect(behavioralCorpus.fixture.revision).not.toBe(markdownCorpus.fixture.revision);
    expect(behavioralCorpus.fixture.diff).not.toBe(markdownCorpus.fixture.diff);
    expect(behavioralCorpus.standardOutput).not.toBe(markdownCorpus.standardOutput);
    expect(fullGraphDigest).not.toBe(bypassGraphDigest);
  });

  it('keeps opposite decisions isolated when bypass finishes while verification is held open', async () => {
    const isolatedVerify = await runIsolated(sharedDocument, behavioralCorpus, true);
    const isolatedBypass = await runIsolated(sharedDocument, markdownCorpus, false);

    const verifyDecideEntered = createDeferred();
    const verifyDecideRelease = createDeferred();
    const verifyHandlerEntered = createDeferred();
    const verifyHandlerRelease = createDeferred();
    const bypassDecideEntered = createDeferred();
    const bypassDecideRelease = createDeferred();

    const events: string[] = [];
    const verifySeen: RecordedCall[] = [];
    const bypassSeen: RecordedCall[] = [];

    const bypassVerification = vi.fn(async () => {
      throw new Error('bypass verification must not run');
    });

    const verifyPromise = runBalancedWorkflowSmoke(sharedDocument, behavioralCorpus.fixture, {
      standard: async (input) => {
        verifySeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return behavioralCorpus.standardOutput;
      },
      decide: async (input) => {
        verifySeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('verify:decide:entered');
        verifyDecideEntered.resolve();
        await verifyDecideRelease.promise;
        events.push('verify:decide:resolved');
        return true;
      },
      verification: async (input) => {
        verifySeen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('verify:handler:entered');
        verifyHandlerEntered.resolve();
        await verifyHandlerRelease.promise;
        events.push('verify:handler:resolved');
        return behavioralCorpus.verificationOutput;
      },
    }).then((result) => {
      events.push('verify:done');
      return result;
    });

    const bypassPromise = runBalancedWorkflowSmoke(sharedDocument, markdownCorpus.fixture, {
      standard: async (input) => {
        bypassSeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return markdownCorpus.standardOutput;
      },
      decide: async (input) => {
        bypassSeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('bypass:decide:entered');
        bypassDecideEntered.resolve();
        await bypassDecideRelease.promise;
        events.push('bypass:decide:resolved');
        return false;
      },
      verification: bypassVerification,
    }).then((result) => {
      events.push('bypass:done');
      return result;
    });

    await Promise.all([verifyDecideEntered.promise, bypassDecideEntered.promise]);

    // Release verify decision first and wait until its verifier handler is open.
    verifyDecideRelease.resolve();
    await verifyHandlerEntered.promise;

    // Complete the entire bypass run while the verifier handler stays open.
    bypassDecideRelease.resolve();
    const bypassResult = await bypassPromise;
    expect(events).toContain('bypass:done');
    expect(events).not.toContain('verify:handler:resolved');
    expect(events).not.toContain('verify:done');

    // Now release the verifier handler so the verify branch can finish.
    verifyHandlerRelease.resolve();
    const verifyResult = await verifyPromise;

    expect(events.indexOf('bypass:done')).toBeLessThan(events.indexOf('verify:handler:resolved'));
    expect(verifyResult).toEqual(isolatedVerify.result);
    expect(bypassResult).toEqual(isolatedBypass.result);
    expect(verifyResult.contentDigest).toBe(fullGraphDigest);
    expect(bypassResult.contentDigest).toBe(bypassGraphDigest);
    expect(bypassVerification).not.toHaveBeenCalled();
    expectBranchCalls(verifySeen, behavioralCorpus, true);
    expectBranchCalls(bypassSeen, markdownCorpus, false);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);
  });

  it('keeps opposite decisions isolated when bypass decides first while verify decision is held open', async () => {
    const isolatedVerify = await runIsolated(sharedDocument, markdownCorpus, true);
    const isolatedBypass = await runIsolated(sharedDocument, behavioralCorpus, false);

    const verifyDecideEntered = createDeferred();
    const verifyDecideRelease = createDeferred();
    const verifyHandlerEntered = createDeferred();
    const verifyHandlerRelease = createDeferred();
    const bypassDecideEntered = createDeferred();
    const bypassDecideRelease = createDeferred();

    const events: string[] = [];
    const verifySeen: RecordedCall[] = [];
    const bypassSeen: RecordedCall[] = [];

    const bypassVerification = vi.fn(async () => {
      throw new Error('bypass verification must not run');
    });

    const bypassPromise = runBalancedWorkflowSmoke(sharedDocument, behavioralCorpus.fixture, {
      standard: async (input) => {
        bypassSeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return behavioralCorpus.standardOutput;
      },
      decide: async (input) => {
        bypassSeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('bypass:decide:entered');
        bypassDecideEntered.resolve();
        await bypassDecideRelease.promise;
        events.push('bypass:decide:resolved');
        return false;
      },
      verification: bypassVerification,
    }).then((result) => {
      events.push('bypass:done');
      return result;
    });

    const verifyPromise = runBalancedWorkflowSmoke(sharedDocument, markdownCorpus.fixture, {
      standard: async (input) => {
        verifySeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return markdownCorpus.standardOutput;
      },
      decide: async (input) => {
        verifySeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('verify:decide:entered');
        verifyDecideEntered.resolve();
        await verifyDecideRelease.promise;
        events.push('verify:decide:resolved');
        return true;
      },
      verification: async (input) => {
        verifySeen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        events.push('verify:handler:entered');
        verifyHandlerEntered.resolve();
        await verifyHandlerRelease.promise;
        events.push('verify:handler:resolved');
        return markdownCorpus.verificationOutput;
      },
    }).then((result) => {
      events.push('verify:done');
      return result;
    });

    await Promise.all([bypassDecideEntered.promise, verifyDecideEntered.promise]);

    // Reverse decision completion order: bypass finishes before verify even decides.
    bypassDecideRelease.resolve();
    const bypassResult = await bypassPromise;
    expect(events).toContain('bypass:done');
    expect(events).not.toContain('verify:decide:resolved');
    expect(events).not.toContain('verify:handler:entered');

    verifyDecideRelease.resolve();
    await verifyHandlerEntered.promise;
    verifyHandlerRelease.resolve();
    const verifyResult = await verifyPromise;

    expect(events.indexOf('bypass:done')).toBeLessThan(events.indexOf('verify:decide:resolved'));
    expect(verifyResult).toEqual(isolatedVerify.result);
    expect(bypassResult).toEqual(isolatedBypass.result);
    expect(verifyResult.contentDigest).toBe(fullGraphDigest);
    expect(bypassResult.contentDigest).toBe(bypassGraphDigest);
    expect(bypassVerification).not.toHaveBeenCalled();
    expectBranchCalls(verifySeen, markdownCorpus, true);
    expectBranchCalls(bypassSeen, behavioralCorpus, false);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);
  });

  it('isolates a rejected verifier on one branch while the bypass branch completes', async () => {
    const isolatedRejected = await runIsolated(sharedDocument, behavioralCorpus, true, 'reject');
    const isolatedBypass = await runIsolated(sharedDocument, markdownCorpus, false);

    const verifyDecideEntered = createDeferred();
    const verifyDecideRelease = createDeferred();
    const verifyHandlerEntered = createDeferred();
    const verifyHandlerRelease = createDeferred();
    const bypassDecideEntered = createDeferred();
    const bypassDecideRelease = createDeferred();

    const verifySeen: RecordedCall[] = [];
    const bypassSeen: RecordedCall[] = [];
    const events: string[] = [];
    const bypassVerification = vi.fn(async () => {
      throw new Error('bypass verification must not run');
    });

    const verifyPromise = runBalancedWorkflowSmoke(sharedDocument, behavioralCorpus.fixture, {
      standard: async (input) => {
        verifySeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return behavioralCorpus.standardOutput;
      },
      decide: async (input) => {
        verifySeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        verifyDecideEntered.resolve();
        await verifyDecideRelease.promise;
        return true;
      },
      verification: async (input) => {
        verifySeen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        verifyHandlerEntered.resolve();
        await verifyHandlerRelease.promise;
        events.push('verify:handler:rejected');
        throw new Error(`synthetic verifier rejected: ${behavioralCorpus.id}`);
      },
    }).then((result) => {
      events.push('verify:done');
      return result;
    });

    const bypassPromise = runBalancedWorkflowSmoke(sharedDocument, markdownCorpus.fixture, {
      standard: async (input) => {
        bypassSeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return markdownCorpus.standardOutput;
      },
      decide: async (input) => {
        bypassSeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        bypassDecideEntered.resolve();
        await bypassDecideRelease.promise;
        return false;
      },
      verification: bypassVerification,
    }).then((result) => {
      events.push('bypass:done');
      return result;
    });

    await Promise.all([verifyDecideEntered.promise, bypassDecideEntered.promise]);
    verifyDecideRelease.resolve();
    await verifyHandlerEntered.promise;

    bypassDecideRelease.resolve();
    const bypassResult = await bypassPromise;
    expect(events).not.toContain('verify:done');

    verifyHandlerRelease.resolve();
    const verifyResult = await verifyPromise;

    expect(events.indexOf('bypass:done')).toBeLessThan(events.indexOf('verify:handler:rejected'));
    expect(verifyResult).toEqual(isolatedRejected.result);
    expect(bypassResult).toEqual(isolatedBypass.result);
    expect(verifyResult.status).toBe('failed');
    expect(verifyResult.replay.prevented).toEqual(['finish']);
    expect(verifyResult.contentDigest).toBe(fullGraphDigest);
    expect(bypassResult.status).toBe('completed');
    expect(bypassResult.contentDigest).toBe(bypassGraphDigest);
    expect(bypassVerification).not.toHaveBeenCalled();
    expectBranchCalls(verifySeen, behavioralCorpus, true);
    expectBranchCalls(bypassSeen, markdownCorpus, false);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);
  });

  it('isolates a rejected verifier that fails before the bypass branch decides', async () => {
    const isolatedRejected = await runIsolated(sharedDocument, markdownCorpus, true, 'reject');
    const isolatedBypass = await runIsolated(sharedDocument, behavioralCorpus, false);

    const verifyDecideEntered = createDeferred();
    const verifyDecideRelease = createDeferred();
    const bypassDecideEntered = createDeferred();
    const bypassDecideRelease = createDeferred();

    const verifySeen: RecordedCall[] = [];
    const bypassSeen: RecordedCall[] = [];
    const events: string[] = [];
    const bypassVerification = vi.fn(async () => {
      throw new Error('bypass verification must not run');
    });

    const verifyPromise = runBalancedWorkflowSmoke(sharedDocument, markdownCorpus.fixture, {
      standard: async (input) => {
        verifySeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return markdownCorpus.standardOutput;
      },
      decide: async (input) => {
        verifySeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        verifyDecideEntered.resolve();
        await verifyDecideRelease.promise;
        return true;
      },
      verification: async (input) => {
        verifySeen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        throw new Error(`synthetic verifier rejected: ${markdownCorpus.id}`);
      },
    }).then((result) => {
      events.push('verify:done');
      return result;
    });

    const bypassPromise = runBalancedWorkflowSmoke(sharedDocument, behavioralCorpus.fixture, {
      standard: async (input) => {
        bypassSeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return behavioralCorpus.standardOutput;
      },
      decide: async (input) => {
        bypassSeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        bypassDecideEntered.resolve();
        await bypassDecideRelease.promise;
        return false;
      },
      verification: bypassVerification,
    }).then((result) => {
      events.push('bypass:done');
      return result;
    });

    await Promise.all([verifyDecideEntered.promise, bypassDecideEntered.promise]);
    verifyDecideRelease.resolve();
    const verifyResult = await verifyPromise;
    expect(events).toEqual(['verify:done']);

    bypassDecideRelease.resolve();
    const bypassResult = await bypassPromise;

    expect(verifyResult).toEqual(isolatedRejected.result);
    expect(bypassResult).toEqual(isolatedBypass.result);
    expect(verifyResult.status).toBe('failed');
    expect(verifyResult.contentDigest).toBe(fullGraphDigest);
    expect(bypassResult.status).toBe('completed');
    expect(bypassResult.contentDigest).toBe(bypassGraphDigest);
    expect(bypassVerification).not.toHaveBeenCalled();
    expectBranchCalls(verifySeen, markdownCorpus, true);
    expectBranchCalls(bypassSeen, behavioralCorpus, false);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);
  });

  it('isolates a failed decision on one branch while the verifying branch finishes', async () => {
    const isolatedFailedDecision = await runIsolated(sharedDocument, markdownCorpus, 'reject');
    const isolatedVerify = await runIsolated(sharedDocument, behavioralCorpus, true);

    const failedDecideEntered = createDeferred();
    const failedDecideRelease = createDeferred();
    const verifyDecideEntered = createDeferred();
    const verifyDecideRelease = createDeferred();
    const verifyHandlerEntered = createDeferred();
    const verifyHandlerRelease = createDeferred();

    const failedSeen: RecordedCall[] = [];
    const verifySeen: RecordedCall[] = [];
    const events: string[] = [];
    const failedVerification = vi.fn(async () => {
      throw new Error('verification must not run after decision failure');
    });

    const failedPromise = runBalancedWorkflowSmoke(sharedDocument, markdownCorpus.fixture, {
      standard: async (input) => {
        failedSeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return markdownCorpus.standardOutput;
      },
      decide: async (input) => {
        failedSeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        failedDecideEntered.resolve();
        await failedDecideRelease.promise;
        throw new Error(`synthetic decision failed: ${markdownCorpus.id}`);
      },
      verification: failedVerification,
    }).then((result) => {
      events.push('failed-decision:done');
      return result;
    });

    const verifyPromise = runBalancedWorkflowSmoke(sharedDocument, behavioralCorpus.fixture, {
      standard: async (input) => {
        verifySeen.push({ stage: 'standard', fixture: { ...input.fixture } });
        return behavioralCorpus.standardOutput;
      },
      decide: async (input) => {
        verifySeen.push({
          stage: 'decide',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        verifyDecideEntered.resolve();
        await verifyDecideRelease.promise;
        return true;
      },
      verification: async (input) => {
        verifySeen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        verifyHandlerEntered.resolve();
        await verifyHandlerRelease.promise;
        return behavioralCorpus.verificationOutput;
      },
    }).then((result) => {
      events.push('verify:done');
      return result;
    });

    await Promise.all([failedDecideEntered.promise, verifyDecideEntered.promise]);

    // Hold the verifying branch's verifier open while the other branch's decision fails.
    verifyDecideRelease.resolve();
    await verifyHandlerEntered.promise;

    failedDecideRelease.resolve();
    const failedResult = await failedPromise;
    expect(events).toEqual(['failed-decision:done']);

    verifyHandlerRelease.resolve();
    const verifyResult = await verifyPromise;

    expect(failedResult).toEqual(isolatedFailedDecision.result);
    expect(verifyResult).toEqual(isolatedVerify.result);
    expect(failedResult.status).toBe('failed');
    expect(failedResult.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
    ]);
    expect(failedResult.replay.ready).toEqual(['verify']);
    expect(failedResult.contentDigest).toBe(fullGraphDigest);
    expect(verifyResult.status).toBe('completed');
    expect(verifyResult.contentDigest).toBe(fullGraphDigest);
    expect(failedVerification).not.toHaveBeenCalled();
    expectBranchCalls(failedSeen, markdownCorpus, false);
    expectBranchCalls(verifySeen, behavioralCorpus, true);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);

    // Confirm the original parsed workflow document remains reusable after concurrent failures.
    const followUp = await runIsolated(sharedDocument, behavioralCorpus, false);
    expect(followUp.result.status).toBe('completed');
    expect(followUp.result.contentDigest).toBe(bypassGraphDigest);
    expect(followUp.verificationCalls).toBe(0);
    expectBranchCalls(followUp.seen, behavioralCorpus, false);
    expect(sharedDocument).toEqual(initialDocumentSnapshot);
  });
});
