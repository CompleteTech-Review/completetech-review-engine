import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  runAdversarialWorkflowSmoke,
  type ChallengerAssessment,
  type PrimaryAssessment,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';
import { runBalancedWorkflowSmoke, type BalancedHandlers } from '../src/balanced-workflow-smoke.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const balancedDocument: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-balanced-v1.json', import.meta.url),
    'utf8',
  ),
);
const balancedFull = WorkflowDocumentSchema.parse(balancedDocument);
const balancedFullDigest = hashJson(balancedFull);
const balancedReduced = WorkflowDocumentSchema.parse({
  ...balancedFull,
  nodes: balancedFull.nodes
    .filter((node) => node.id !== 'verify')
    .map((node) => (node.id === 'finish' ? { ...node, dependsOn: ['standard'] } : node)),
});
const balancedReducedDigest = hashJson(balancedReduced);
const balancedFixture1 = { revision: 'rev-1', diff: 'synthetic diff requiring verification' };
const balancedFixture2 = { revision: 'rev-2', diff: 'synthetic clean diff' };

const adversarialDocument: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
    'utf8',
  ),
);
const adversarialDigest = '98910e38354042ff93dab00ca06aad02e99a58cba944490a97ae505850a7d4c7';
const adversarialPin = {
  key: 'fixture-adversarial',
  version: 1,
  contentDigest: adversarialDigest,
};
const headSha1 = 'a'.repeat(40);
const headSha2 = 'b'.repeat(40);
const adversarialFixture1 = { headSha: headSha1, change: 'synthetic disputed change' };
const adversarialFixture2 = { headSha: headSha2, change: 'synthetic clean change' };
const finding1 = {
  id: 'finding-1',
  headSha: headSha1,
  agentId: 'primary-one',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  status: 'open',
} as const;
const primary1: PrimaryAssessment = {
  agentId: 'primary-one',
  vendor: 'vendor-one',
  finding: finding1,
};
const challenger1: ChallengerAssessment = {
  agentId: 'challenger-one',
  findingId: finding1.id,
  vote: 'disagree',
};
const verifier1 = {
  findingId: finding1.id,
  headSha: headSha1,
  agentId: 'verifier-one',
  vendor: 'verifier-vendor-one',
  tier: 'verifier' as const,
  verdict: 'confirmed' as const,
  evidenceLevel: 'test_reproduced' as const,
  evidenceRef: 'fixture:finding-1',
};
const primary2: PrimaryAssessment = {
  agentId: 'primary-two',
  vendor: 'vendor-two',
  finding: null,
};
const challenger2: ChallengerAssessment = {
  agentId: 'challenger-two',
  findingId: null,
  vote: 'agree',
};

describe('preset handler continuity: balanced workflow smoke', () => {
  it('binds each invocation to its initial callbacks and preserves receiver semantics when resumed in reverse order', async () => {
    const standard1Gate = deferred<string>();
    const standard1Started = deferred<void>();
    const receivers: Array<{ run: string; step: string; receiver: unknown }> = [];
    const seenByRun1Decide: Array<{ fixture: unknown; standardResult: string }> = [];
    const seenByRun1Verify: Array<{ fixture: unknown; nodeId: string; standardResult: string }> =
      [];
    const seenByRun2Decide: Array<{ fixture: unknown; standardResult: string }> = [];
    const unexpectedRun2Verify = vi.fn(async () => 'unexpected-verify-2');

    const handlers: BalancedHandlers & { tag: string } = {
      tag: 'shared-balanced-host',
      async standard() {
        receivers.push({ run: 'run-1', step: 'standard', receiver: this });
        standard1Started.resolve();
        return standard1Gate.promise;
      },
      async decide(input) {
        receivers.push({ run: 'run-1', step: 'decide', receiver: this });
        seenByRun1Decide.push(input);
        return true;
      },
      async verification(input) {
        receivers.push({ run: 'run-1', step: 'verification', receiver: this });
        seenByRun1Verify.push(input);
        return `verified:${input.standardResult}`;
      },
    };

    const run1Promise = runBalancedWorkflowSmoke(balancedDocument, balancedFixture1, handlers);
    await standard1Started.promise;

    // Replace all callbacks on the same object before starting run 2 (skips verification).
    handlers.standard = async function () {
      receivers.push({ run: 'run-2', step: 'standard', receiver: this });
      return 'standard-result-2';
    };
    handlers.decide = async function (input) {
      receivers.push({ run: 'run-2', step: 'decide', receiver: this });
      seenByRun2Decide.push(input);
      return false;
    };
    handlers.verification = unexpectedRun2Verify;

    const run2Result = await runBalancedWorkflowSmoke(balancedDocument, balancedFixture2, handlers);

    // Resume run 1 after run 2 has already finished.
    standard1Gate.resolve('standard-result-1');
    const run1Result = await run1Promise;

    expect(run2Result.status).toBe('completed');
    expect(run2Result.contentDigest).toBe(balancedReducedDigest);
    expect(run2Result.contentDigest).not.toBe(balancedFullDigest);
    expect(run2Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(run2Result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['finish', 'standard', 'start'],
    });

    expect(run1Result.status).toBe('completed');
    expect(run1Result.contentDigest).toBe(balancedFullDigest);
    expect(run1Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(run1Result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['finish', 'standard', 'start', 'verify'],
    });

    expect(seenByRun1Decide).toEqual([
      { fixture: balancedFixture1, standardResult: 'standard-result-1' },
    ]);
    expect(seenByRun1Verify).toEqual([
      { fixture: balancedFixture1, nodeId: 'verify', standardResult: 'standard-result-1' },
    ]);
    expect(seenByRun2Decide).toEqual([
      { fixture: balancedFixture2, standardResult: 'standard-result-2' },
    ]);
    expect(unexpectedRun2Verify).not.toHaveBeenCalled();

    expect(receivers.map(({ run, step }) => `${run}:${step}`)).toEqual([
      'run-1:standard',
      'run-2:standard',
      'run-2:decide',
      'run-1:decide',
      'run-1:verification',
    ]);
    expect(receivers.every((entry) => entry.receiver === handlers)).toBe(true);
  });

  it('isolates a rejected replacement verification callback to the second run when paused inside decide', async () => {
    const decide1Gate = deferred<boolean>();
    const decide1Started = deferred<void>();
    const run1Verify = vi.fn(async () => 'verify-1-ok');
    const run2Verify = vi.fn(async () => {
      throw new Error('verify-2-boom');
    });

    const handlers: BalancedHandlers = {
      standard: async () => 'standard-result-1',
      decide: async () => {
        decide1Started.resolve();
        return decide1Gate.promise;
      },
      verification: run1Verify,
    };

    const run1Promise = runBalancedWorkflowSmoke(balancedDocument, balancedFixture1, handlers);
    await decide1Started.promise;

    handlers.standard = async () => 'standard-result-2';
    handlers.decide = async () => true;
    handlers.verification = run2Verify;

    const run2Result = await runBalancedWorkflowSmoke(balancedDocument, balancedFixture2, handlers);

    decide1Gate.resolve(true);
    const run1Result = await run1Promise;

    expect(run2Result.status).toBe('failed');
    expect(run2Result.contentDigest).toBe(balancedFullDigest);
    expect(run2Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'failed' },
    ]);
    expect(run2Result.replay.prevented).toEqual(['finish']);
    expect(run2Verify).toHaveBeenCalledExactlyOnceWith({
      fixture: balancedFixture2,
      nodeId: 'verify',
      standardResult: 'standard-result-2',
    });

    expect(run1Result.status).toBe('completed');
    expect(run1Result.contentDigest).toBe(balancedFullDigest);
    expect(run1Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(run1Verify).toHaveBeenCalledExactlyOnceWith({
      fixture: balancedFixture1,
      nodeId: 'verify',
      standardResult: 'standard-result-1',
    });
  });

  it('keeps a rejected initial decide callback bound to the first run after replacement', async () => {
    const standard1Gate = deferred<string>();
    const standard1Started = deferred<void>();
    const run1Verify = vi.fn(async () => 'verify-1-unused');
    const run2Decide = vi.fn(async () => false);
    const run2Verify = vi.fn(async () => 'verify-2-unused');

    const handlers: BalancedHandlers = {
      standard: async () => {
        standard1Started.resolve();
        return standard1Gate.promise;
      },
      decide: async () => {
        throw new Error('decide-1-boom');
      },
      verification: run1Verify,
    };

    const run1Promise = runBalancedWorkflowSmoke(balancedDocument, balancedFixture1, handlers);
    await standard1Started.promise;

    handlers.standard = async () => 'standard-result-2';
    handlers.decide = run2Decide;
    handlers.verification = run2Verify;

    const run2Result = await runBalancedWorkflowSmoke(balancedDocument, balancedFixture2, handlers);

    standard1Gate.resolve('standard-result-1');
    const run1Result = await run1Promise;

    expect(run2Result.status).toBe('completed');
    expect(run2Result.contentDigest).toBe(balancedReducedDigest);
    expect(run2Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(run2Decide).toHaveBeenCalledExactlyOnceWith({
      fixture: balancedFixture2,
      standardResult: 'standard-result-2',
    });
    expect(run2Verify).not.toHaveBeenCalled();

    expect(run1Result.status).toBe('failed');
    expect(run1Result.contentDigest).toBe(balancedFullDigest);
    expect(run1Result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
    ]);
    expect(run1Result.replay.ready).toEqual(['verify']);
    expect(run1Verify).not.toHaveBeenCalled();
  });

  it('does not read handler getters before validating the graph', async () => {
    const standardGetter = vi.fn(() => async () => 'unused');
    const handlers = {
      get standard() {
        return standardGetter();
      },
      decide: async () => false,
      verification: async () => 'unused',
    };

    await expect(
      runBalancedWorkflowSmoke({}, balancedFixture1, handlers as BalancedHandlers),
    ).rejects.toThrow();
    expect(standardGetter).not.toHaveBeenCalled();
  });
});

describe('preset handler continuity: adversarial workflow smoke', () => {
  it('binds each invocation to its initial callbacks, identities, and receiver when resumed in reverse order', async () => {
    const primary1Gate = deferred<PrimaryAssessment>();
    const primary1Started = deferred<void>();
    const receivers: Array<{ run: string; step: string; receiver: unknown }> = [];
    const arbiter1Calls: Array<{
      fixture: unknown;
      primary: PrimaryAssessment;
      challenger: ChallengerAssessment;
    }> = [];
    const arbiter2Calls: Array<{
      fixture: unknown;
      primary: PrimaryAssessment;
      challenger: ChallengerAssessment;
    }> = [];

    const handlers: SmokeHandlers & { tag: string } = {
      tag: 'shared-adversarial-host',
      async primary() {
        receivers.push({ run: 'run-1', step: 'primary', receiver: this });
        primary1Started.resolve();
        return primary1Gate.promise;
      },
      async challenger() {
        receivers.push({ run: 'run-1', step: 'challenger', receiver: this });
        return challenger1;
      },
      async arbiter(fixture, primary, challenger) {
        receivers.push({ run: 'run-1', step: 'arbiter', receiver: this });
        arbiter1Calls.push({ fixture, primary, challenger });
        return verifier1;
      },
    };

    const run1Promise = runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture1 },
      handlers,
    );
    await primary1Started.promise;

    handlers.primary = async function () {
      receivers.push({ run: 'run-2', step: 'primary', receiver: this });
      return primary2;
    };
    handlers.challenger = async function () {
      receivers.push({ run: 'run-2', step: 'challenger', receiver: this });
      return challenger2;
    };
    handlers.arbiter = async function (fixture, primary, challenger) {
      receivers.push({ run: 'run-2', step: 'arbiter', receiver: this });
      arbiter2Calls.push({ fixture, primary, challenger });
      return undefined;
    };

    const run2Result = await runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture2 },
      handlers,
    );

    primary1Gate.resolve(primary1);
    const run1Result = await run1Promise;

    expect(run2Result).toMatchObject({
      status: 'complete',
      primary: primary2,
      challenger: challenger2,
      outcome: { outcome: 'no_finding' },
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'succeeded' },
        { nodeId: 'arbiter', status: 'succeeded' },
        { nodeId: 'end', status: 'succeeded' },
      ],
    });
    expect(run2Result.graph).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['arbiter', 'challenger', 'end', 'primary', 'start'],
    });

    expect(run1Result).toMatchObject({
      status: 'complete',
      primary: primary1,
      challenger: challenger1,
      outcome: { outcome: 'veto', dissentingAgentIds: ['challenger-one'] },
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'succeeded' },
        { nodeId: 'arbiter', status: 'succeeded' },
        { nodeId: 'end', status: 'succeeded' },
      ],
    });
    expect(run1Result.graph).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['arbiter', 'challenger', 'end', 'primary', 'start'],
    });

    expect(arbiter1Calls).toEqual([
      { fixture: adversarialFixture1, primary: primary1, challenger: challenger1 },
    ]);
    expect(arbiter2Calls).toEqual([
      { fixture: adversarialFixture2, primary: primary2, challenger: challenger2 },
    ]);

    expect(receivers.map(({ run, step }) => `${run}:${step}`)).toEqual([
      'run-1:primary',
      'run-2:primary',
      'run-2:challenger',
      'run-2:arbiter',
      'run-1:challenger',
      'run-1:arbiter',
    ]);
    expect(receivers.every((entry) => entry.receiver === handlers)).toBe(true);
  });

  it('isolates a rejected replacement arbiter callback to the second run when paused inside challenger', async () => {
    const challenger1Gate = deferred<ChallengerAssessment>();
    const challenger1Started = deferred<void>();
    const arbiter1 = vi.fn(async () => verifier1);
    const arbiter2 = vi.fn(async () => {
      throw new Error('arbiter-2-boom');
    });

    const handlers: SmokeHandlers = {
      primary: async () => primary1,
      challenger: async () => {
        challenger1Started.resolve();
        return challenger1Gate.promise;
      },
      arbiter: arbiter1,
    };

    const run1Promise = runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture1 },
      handlers,
    );
    await challenger1Started.promise;

    const primary2WithFinding: PrimaryAssessment = {
      agentId: 'primary-two',
      vendor: 'vendor-two',
      finding: { ...finding1, id: 'finding-2', headSha: headSha2, agentId: 'primary-two' },
    };
    const challenger2ForFinding: ChallengerAssessment = {
      agentId: 'challenger-two',
      findingId: 'finding-2',
      vote: 'disagree',
    };
    handlers.primary = async () => primary2WithFinding;
    handlers.challenger = async () => challenger2ForFinding;
    handlers.arbiter = arbiter2;

    const run2Result = await runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture2 },
      handlers,
    );

    challenger1Gate.resolve(challenger1);
    const run1Result = await run1Promise;

    expect(run2Result).toMatchObject({
      status: 'incomplete',
      failedNode: 'arbiter',
      primary: primary2WithFinding,
      challenger: challenger2ForFinding,
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'succeeded' },
        { nodeId: 'arbiter', status: 'failed' },
      ],
      graph: { prevented: ['end'] },
    });
    expect(arbiter2).toHaveBeenCalledExactlyOnceWith(
      adversarialFixture2,
      primary2WithFinding,
      challenger2ForFinding,
    );

    expect(run1Result).toMatchObject({
      status: 'complete',
      primary: primary1,
      challenger: challenger1,
      outcome: { outcome: 'veto', dissentingAgentIds: ['challenger-one'] },
    });
    expect(arbiter1).toHaveBeenCalledExactlyOnceWith(adversarialFixture1, primary1, challenger1);
  });

  it('keeps a rejected initial challenger callback bound to the first run after replacement', async () => {
    const primary1Gate = deferred<PrimaryAssessment>();
    const primary1Started = deferred<void>();
    const arbiter1 = vi.fn(async () => verifier1);
    const arbiter2 = vi.fn(async () => undefined);

    const handlers: SmokeHandlers = {
      primary: async () => {
        primary1Started.resolve();
        return primary1Gate.promise;
      },
      challenger: async () => {
        throw new Error('challenger-1-boom');
      },
      arbiter: arbiter1,
    };

    const run1Promise = runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture1 },
      handlers,
    );
    await primary1Started.promise;

    handlers.primary = async () => primary2;
    handlers.challenger = async () => challenger2;
    handlers.arbiter = arbiter2;

    const run2Result = await runAdversarialWorkflowSmoke(
      { document: adversarialDocument, pin: adversarialPin, fixture: adversarialFixture2 },
      handlers,
    );

    primary1Gate.resolve(primary1);
    const run1Result = await run1Promise;

    expect(run2Result).toMatchObject({
      status: 'complete',
      primary: primary2,
      challenger: challenger2,
      outcome: { outcome: 'no_finding' },
    });
    expect(arbiter2).toHaveBeenCalledExactlyOnceWith(adversarialFixture2, primary2, challenger2);

    expect(run1Result).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      primary: primary1,
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'failed' },
      ],
      graph: { prevented: ['arbiter', 'end'] },
    });
    expect(run1Result).not.toHaveProperty('challenger');
    expect(arbiter1).not.toHaveBeenCalled();
  });

  it('does not read handler getters before validating the pin and graph', async () => {
    const primaryGetter = vi.fn(() => async () => primary1);
    const handlers = {
      get primary() {
        return primaryGetter();
      },
      challenger: async () => challenger1,
      arbiter: async () => verifier1,
    };

    await expect(
      runAdversarialWorkflowSmoke(
        {
          document: adversarialDocument,
          pin: { ...adversarialPin, contentDigest: 'c'.repeat(64) },
          fixture: adversarialFixture1,
        },
        handlers as SmokeHandlers,
      ),
    ).rejects.toThrow();
    expect(primaryGetter).not.toHaveBeenCalled();
  });
});
