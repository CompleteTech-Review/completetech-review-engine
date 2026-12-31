import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  runAdversarialWorkflowSmoke,
  type ChallengerAssessment,
  type PrimaryAssessment,
  type SmokeFixture,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';
import type { OfflineArbitrationInput } from '../src/offline-arbitration.js';

const bytes = readFileSync(
  new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
);
const document: unknown = JSON.parse(bytes.toString());
const digest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
const pin = { key: 'fixture-adversarial', version: 1, contentDigest: digest };
const findingId = 'rounding';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface RunSpec {
  fixture: SmokeFixture;
  primary: PrimaryAssessment;
  challenger: ChallengerAssessment;
  verifier: OfflineArbitrationInput['verifier'];
}

function makeRunSpec(headChar: string, vote: 'agree' | 'disagree'): RunSpec {
  const headSha = headChar.repeat(40);
  const agentPrefix = headChar === 'a' ? 'alpha' : 'beta';
  const primary: PrimaryAssessment = {
    agentId: `${agentPrefix}-primary`,
    vendor: `${agentPrefix}-primary-vendor`,
    finding: {
      id: findingId,
      headSha,
      agentId: `${agentPrefix}-primary`,
      severity: 'blocker',
      evidenceLevel: 'test_reproduced',
      status: 'open',
    },
  };
  const challenger: ChallengerAssessment = {
    agentId: `${agentPrefix}-challenger`,
    findingId,
    vote,
  };
  const verifier: OfflineArbitrationInput['verifier'] =
    vote === 'disagree'
      ? {
          findingId,
          headSha,
          agentId: `${agentPrefix}-verifier`,
          vendor: `${agentPrefix}-verifier-vendor`,
          tier: 'verifier',
          verdict: 'confirmed',
          evidenceLevel: 'test_reproduced',
          evidenceRef: `fixture:${agentPrefix}:${findingId}`,
        }
      : undefined;
  return {
    fixture: { headSha, change: `synthetic ${agentPrefix} rounding change` },
    primary,
    challenger,
    verifier,
  };
}

function mutateArbiterCopies(
  fixture: SmokeFixture,
  primary: PrimaryAssessment,
  challenger: ChallengerAssessment,
) {
  fixture.headSha = 'f'.repeat(40);
  fixture.change = 'mutated change';
  primary.agentId = 'mutated-primary';
  primary.vendor = 'mutated-vendor';
  if (primary.finding) {
    primary.finding.id = 'mutated-finding';
    primary.finding.headSha = 'f'.repeat(40);
    primary.finding.agentId = 'mutated-primary';
    primary.finding.severity = 'low';
    primary.finding.evidenceLevel = 'model_inferred';
    primary.finding.status = 'resolved';
  }
  challenger.agentId = 'mutated-challenger';
  challenger.findingId = 'mutated-finding';
  challenger.vote = 'abstain';
}

function createControlHandlers(spec: RunSpec): SmokeHandlers {
  return {
    primary: async () => structuredClone(spec.primary),
    challenger: async () => structuredClone(spec.challenger),
    arbiter: async () => structuredClone(spec.verifier),
  };
}

function createGatedHandlers(options?: { mutateAtArbiter?: boolean }) {
  const primaryStarted = deferred<void>();
  const primaryGate = deferred<PrimaryAssessment | undefined>();
  const challengerStarted = deferred<void>();
  const challengerGate = deferred<ChallengerAssessment | undefined>();
  const arbiterStarted = deferred<void>();
  const arbiterGate = deferred<OfflineArbitrationInput['verifier']>();
  const observedArbiterInputs: Array<{
    fixture: SmokeFixture;
    primary: PrimaryAssessment;
    challenger: ChallengerAssessment;
  }> = [];

  const handlers: SmokeHandlers = {
    primary: vi.fn(async () => {
      primaryStarted.resolve();
      return primaryGate.promise;
    }),
    challenger: vi.fn(async () => {
      challengerStarted.resolve();
      return challengerGate.promise;
    }),
    arbiter: vi.fn(async (fixture, primary, challenger) => {
      observedArbiterInputs.push({
        fixture: structuredClone(fixture),
        primary: structuredClone(primary),
        challenger: structuredClone(challenger),
      });
      if (options?.mutateAtArbiter) {
        mutateArbiterCopies(fixture, primary, challenger);
      }
      arbiterStarted.resolve();
      return arbiterGate.promise;
    }),
  };

  return {
    handlers,
    primaryStarted: primaryStarted.promise,
    primaryGate,
    challengerStarted: challengerStarted.promise,
    challengerGate,
    arbiterStarted: arbiterStarted.promise,
    arbiterGate,
    observedArbiterInputs,
  };
}

describe('adversarial run isolation', () => {
  it.each(['alpha-first', 'beta-first'] as const)(
    'isolates interleaved overlapping runs with identical finding IDs (%s)',
    async (finishOrder) => {
      const alphaSpec = makeRunSpec('a', 'disagree');
      const betaSpec = makeRunSpec('b', 'agree');
      const alphaFixtureSnapshot = structuredClone(alphaSpec.fixture);
      const betaFixtureSnapshot = structuredClone(betaSpec.fixture);
      const documentSnapshot = structuredClone(document);

      const alphaControl = await runAdversarialWorkflowSmoke(
        { document, pin, fixture: alphaSpec.fixture },
        createControlHandlers(alphaSpec),
      );
      const betaControl = await runAdversarialWorkflowSmoke(
        { document, pin, fixture: betaSpec.fixture },
        createControlHandlers(betaSpec),
      );
      expect(alphaControl).toMatchObject({
        status: 'complete',
        outcome: { outcome: 'veto', dissentingAgentIds: ['alpha-challenger'] },
      });
      expect(betaControl).toMatchObject({
        status: 'complete',
        outcome: { outcome: 'not_disputed', reason: 'no_dissent' },
      });

      const alpha = createGatedHandlers({ mutateAtArbiter: true });
      const beta = createGatedHandlers({ mutateAtArbiter: true });

      const alphaPromise = runAdversarialWorkflowSmoke(
        { document, pin, fixture: alphaSpec.fixture },
        alpha.handlers,
      );
      const betaPromise = runAdversarialWorkflowSmoke(
        { document, pin, fixture: betaSpec.fixture },
        beta.handlers,
      );

      await Promise.all([alpha.primaryStarted, beta.primaryStarted]);

      beta.primaryGate.resolve(structuredClone(betaSpec.primary));
      await beta.challengerStarted;
      alpha.primaryGate.resolve(structuredClone(alphaSpec.primary));
      await alpha.challengerStarted;

      alpha.challengerGate.resolve(structuredClone(alphaSpec.challenger));
      await alpha.arbiterStarted;
      beta.challengerGate.resolve(structuredClone(betaSpec.challenger));
      await beta.arbiterStarted;

      expect(alpha.observedArbiterInputs).toEqual([
        {
          fixture: alphaFixtureSnapshot,
          primary: alphaSpec.primary,
          challenger: alphaSpec.challenger,
        },
      ]);
      expect(beta.observedArbiterInputs).toEqual([
        {
          fixture: betaFixtureSnapshot,
          primary: betaSpec.primary,
          challenger: betaSpec.challenger,
        },
      ]);

      let alphaResult: Awaited<typeof alphaPromise>;
      let betaResult: Awaited<typeof betaPromise>;
      if (finishOrder === 'alpha-first') {
        alpha.arbiterGate.resolve(structuredClone(alphaSpec.verifier));
        alphaResult = await alphaPromise;
        beta.arbiterGate.resolve(structuredClone(betaSpec.verifier));
        betaResult = await betaPromise;
      } else {
        beta.arbiterGate.resolve(structuredClone(betaSpec.verifier));
        betaResult = await betaPromise;
        alpha.arbiterGate.resolve(structuredClone(alphaSpec.verifier));
        alphaResult = await alphaPromise;
      }

      expect(alphaResult).toEqual(alphaControl);
      expect(betaResult).toEqual(betaControl);
      expect(alphaSpec.fixture).toEqual(alphaFixtureSnapshot);
      expect(betaSpec.fixture).toEqual(betaFixtureSnapshot);
      expect(document).toEqual(documentSnapshot);
    },
  );

  it('stops only the graph with an invalid challenger while the sibling completes', async () => {
    const alphaSpec = makeRunSpec('a', 'disagree');
    const betaSpec = makeRunSpec('b', 'agree');
    const invalidChallenger: ChallengerAssessment = {
      agentId: alphaSpec.primary.agentId,
      findingId,
      vote: 'disagree',
    };

    const alphaControl = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: alphaSpec.fixture },
      {
        primary: async () => structuredClone(alphaSpec.primary),
        challenger: async () => structuredClone(invalidChallenger),
        arbiter: async () => structuredClone(alphaSpec.verifier),
      },
    );
    const betaControl = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: betaSpec.fixture },
      createControlHandlers(betaSpec),
    );

    const alpha = createGatedHandlers();
    const beta = createGatedHandlers({ mutateAtArbiter: true });

    const alphaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: alphaSpec.fixture },
      alpha.handlers,
    );
    const betaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: betaSpec.fixture },
      beta.handlers,
    );

    await Promise.all([alpha.primaryStarted, beta.primaryStarted]);
    alpha.primaryGate.resolve(structuredClone(alphaSpec.primary));
    beta.primaryGate.resolve(structuredClone(betaSpec.primary));
    await Promise.all([alpha.challengerStarted, beta.challengerStarted]);

    alpha.challengerGate.resolve(structuredClone(invalidChallenger));
    const alphaResult = await alphaPromise;

    expect(alphaResult).toEqual(alphaControl);
    expect(alphaResult).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      primary: alphaSpec.primary,
      graph: { prevented: ['arbiter', 'end'] },
    });
    expect(alphaResult).not.toHaveProperty('challenger');
    expect(alpha.handlers.arbiter).not.toHaveBeenCalled();

    beta.challengerGate.resolve(structuredClone(betaSpec.challenger));
    await beta.arbiterStarted;
    beta.arbiterGate.resolve(structuredClone(betaSpec.verifier));
    const betaResult = await betaPromise;

    expect(betaResult).toEqual(betaControl);
    expect(betaResult).toMatchObject({
      status: 'complete',
      outcome: { outcome: 'not_disputed', reason: 'no_dissent' },
    });
  });

  it('stops only the graph whose arbiter rejects while the sibling completes', async () => {
    const alphaSpec = makeRunSpec('a', 'disagree');
    const betaSpec = makeRunSpec('b', 'agree');

    const alphaControl = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: alphaSpec.fixture },
      {
        primary: async () => structuredClone(alphaSpec.primary),
        challenger: async () => structuredClone(alphaSpec.challenger),
        arbiter: async () => {
          throw new Error('arbiter rejected');
        },
      },
    );
    const betaControl = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: betaSpec.fixture },
      createControlHandlers(betaSpec),
    );

    const alpha = createGatedHandlers({ mutateAtArbiter: true });
    const beta = createGatedHandlers({ mutateAtArbiter: true });

    const alphaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: alphaSpec.fixture },
      alpha.handlers,
    );
    const betaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: betaSpec.fixture },
      beta.handlers,
    );

    await Promise.all([alpha.primaryStarted, beta.primaryStarted]);
    beta.primaryGate.resolve(structuredClone(betaSpec.primary));
    await beta.challengerStarted;
    alpha.primaryGate.resolve(structuredClone(alphaSpec.primary));
    await alpha.challengerStarted;

    alpha.challengerGate.resolve(structuredClone(alphaSpec.challenger));
    beta.challengerGate.resolve(structuredClone(betaSpec.challenger));
    await Promise.all([alpha.arbiterStarted, beta.arbiterStarted]);

    alpha.arbiterGate.reject(new Error('arbiter rejected'));
    const alphaResult = await alphaPromise;

    expect(alphaResult).toEqual(alphaControl);
    expect(alphaResult).toMatchObject({
      status: 'incomplete',
      failedNode: 'arbiter',
      primary: alphaSpec.primary,
      challenger: alphaSpec.challenger,
      graph: { prevented: ['end'] },
    });
    expect(alphaResult).not.toHaveProperty('outcome');

    beta.arbiterGate.resolve(structuredClone(betaSpec.verifier));
    const betaResult = await betaPromise;

    expect(betaResult).toEqual(betaControl);
    expect(betaResult).toMatchObject({
      status: 'complete',
      outcome: { outcome: 'not_disputed', reason: 'no_dissent' },
    });
  });
});
