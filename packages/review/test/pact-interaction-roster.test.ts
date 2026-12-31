import { describe, expect, it } from 'vitest';
import {
  evaluatePactInteractionRoster,
  type PactInteractionIdentity,
} from '../src/pact-interaction-roster.js';
import type { PactInteractionVerificationInput } from '../src/pact-interaction-verification.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const identity = (interactionId: string, overrides: Partial<PactInteractionIdentity> = {}) => ({
  consumer: 'checkout-web',
  provider: 'orders-api',
  contractRevision: 'rev-1',
  interactionId,
  ...overrides,
});
const result = (
  id: string,
  exact: PactInteractionIdentity,
  status: 'response_mismatch' | 'passed' | 'skipped' | 'pending' | 'setup_failure',
) => ({ ...scope, id, ...exact, status, description: 'same human description' });
function verification(
  results: PactInteractionVerificationInput['results'],
): PactInteractionVerificationInput {
  return {
    scope,
    complete: true,
    attestation: { scopeVerified: true, executionVerified: true },
    findings: [{ id: 'finding-1', evidenceLevel: 'static_tool' }],
    associations: [
      {
        ...scope,
        findingId: 'finding-1',
        consumer: 'checkout-web',
        provider: 'orders-api',
        contractRevision: 'rev-1',
        interactionId: 'get-order',
      },
    ],
    results,
  };
}

describe('Pact interaction roster gate', () => {
  it('checks exact identities across contracts and lets a uniquely linked mismatch reproduce', () => {
    const expected = [
      identity('get-order'),
      identity('get-order', { consumer: 'mobile-app', contractRevision: 'rev-2' }),
    ];
    const output = evaluatePactInteractionRoster({
      roster: expected,
      verification: verification([
        result('pact-a', expected[0]!, 'response_mismatch'),
        result('pact-b', expected[1]!, 'passed'),
      ]),
    });
    expect(output.coverage).toEqual({
      complete: true,
      missing: [],
      extra: [],
      repeated: [],
      conflicting: [],
    });
    expect(output.evaluation?.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(output.evaluation?.records.map((record) => record.classification)).toEqual([
      'verified_response_mismatch',
      'passed',
    ]);
  });

  it('reports missing and extra identities, including a changed contract revision', () => {
    const expected = identity('get-order', { contractRevision: 'current-revision' });
    const old = identity('get-order', { contractRevision: 'old-revision' });
    const output = evaluatePactInteractionRoster({
      roster: [expected],
      verification: verification([result('old-run', old, 'response_mismatch')]),
    });
    expect(output.coverage.missing).toEqual([expected]);
    expect(output.coverage.extra).toEqual([old]);
    expect(output.evaluation).toBeNull();
  });

  it('reports repeated and conflicting observations separately', () => {
    const exact = identity('get-order');
    const output = evaluatePactInteractionRoster({
      roster: [exact],
      verification: verification([
        result('run-1', exact, 'passed'),
        result('run-2', exact, 'response_mismatch'),
      ]),
    });
    expect(output.coverage.repeated).toEqual([{ identity: exact, resultIds: ['run-1', 'run-2'] }]);
    expect(output.coverage.conflicting).toEqual([
      { identity: exact, statuses: ['passed', 'response_mismatch'] },
    ]);
    expect(output.evaluation).toBeNull();
  });

  it('reports repeated identical outcomes without calling them conflicting', () => {
    const exact = identity('get-order');
    const output = evaluatePactInteractionRoster({
      roster: [exact],
      verification: verification([
        result('run-1', exact, 'passed'),
        result('run-2', exact, 'passed'),
      ]),
    });
    expect(output.coverage.repeated).toEqual([{ identity: exact, resultIds: ['run-1', 'run-2'] }]);
    expect(output.coverage.conflicting).toEqual([]);
    expect(output.evaluation).toBeNull();
  });

  it('retains pending, setup failure, passed and skipped outcomes on a complete roster', () => {
    const expected = [
      identity('pending'),
      identity('setup'),
      identity('passed'),
      identity('skipped'),
    ];
    const output = evaluatePactInteractionRoster({
      roster: expected,
      verification: verification([
        result('pending-run', expected[0]!, 'pending'),
        result('setup-run', expected[1]!, 'setup_failure'),
        result('passed-run', expected[2]!, 'passed'),
        result('skipped-run', expected[3]!, 'skipped'),
      ]),
    });
    expect(output.evaluation?.records.map((record) => record.classification)).toEqual([
      'passed',
      'pending',
      'setup_failure',
      'skipped',
    ]);
    expect(output.evaluation?.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('is stable under reordering and rejects duplicate expected identities', () => {
    const first = identity('first');
    const second = identity('second', { provider: 'billing-api' });
    const forward = evaluatePactInteractionRoster({
      roster: [first, second],
      verification: verification([result('one', first, 'passed'), result('two', second, 'passed')]),
    });
    const reversed = evaluatePactInteractionRoster({
      roster: [second, first],
      verification: verification([result('two', second, 'passed'), result('one', first, 'passed')]),
    });
    expect(reversed).toEqual(forward);
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [first, first],
        verification: verification([]),
      }),
    ).toThrow(/Duplicate Pact roster interaction/);
  });

  it('preserves the complete snapshot requirement for an exact roster', () => {
    const exact = identity('get-order');
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [exact],
        verification: {
          ...verification([result('run', exact, 'passed')]),
          complete: false,
        } as never,
      }),
    ).toThrow();
  });

  it('rejects wrong-scope results before an incomplete roster can report coverage', () => {
    const first = identity('first');
    const second = identity('second');
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [first, second],
        verification: verification([{ ...result('run', first, 'passed'), repositoryId: 99 }]),
      }),
    ).toThrow('Pact verification scope mismatch');
  });

  it('rejects duplicate result IDs before an incomplete roster can report coverage', () => {
    const first = identity('first');
    const second = identity('second');
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [first, second],
        verification: verification([
          result('same-run', first, 'passed'),
          result('same-run', second, 'passed'),
        ]),
      }),
    ).toThrow('Duplicate Pact verification result ID');
  });

  it('validates finding and association integrity before incomplete coverage diagnostics', () => {
    const exact = identity('first');
    const base = verification([result('run', exact, 'passed')]);
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [exact, identity('missing')],
        verification: {
          ...base,
          associations: [{ ...base.associations[0]!, repositoryId: 99 }],
        },
      }),
    ).toThrow('Pact association scope mismatch');
    expect(() =>
      evaluatePactInteractionRoster({
        roster: [exact, identity('missing')],
        verification: {
          ...base,
          associations: [{ ...base.associations[0]!, findingId: 'unknown' }],
        },
      }),
    ).toThrow('Pact association references unknown finding');
  });
});
