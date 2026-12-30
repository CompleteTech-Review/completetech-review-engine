import { describe, expect, it } from 'vitest';
import {
  evaluatePactInteractionVerification,
  type PactInteractionVerificationInput,
} from '../src/pact-interaction-verification.js';

const scope = {
  installationId: 11,
  repositoryId: 22,
  headSha: 'a'.repeat(40),
};

const attestation = {
  scopeVerified: true as const,
  executionVerified: true as const,
};

const baseFinding = {
  id: 'finding-1',
  evidenceLevel: 'static_tool' as const,
};

const baseAssociation = {
  ...scope,
  findingId: 'finding-1',
  consumer: 'checkout-web',
  provider: 'orders-api',
  contractRevision: 'rev-2026-12-01',
  interactionId: 'get-order-200',
};

const baseResult = {
  ...scope,
  id: 'pact-result-1',
  consumer: 'checkout-web',
  provider: 'orders-api',
  contractRevision: 'rev-2026-12-01',
  interactionId: 'get-order-200',
  description: 'get order by id',
  status: 'response_mismatch' as const,
};

function makeInput(
  overrides: Partial<PactInteractionVerificationInput> = {},
): PactInteractionVerificationInput {
  return {
    scope,
    complete: true,
    attestation,
    findings: [baseFinding],
    associations: [baseAssociation],
    results: [baseResult],
    ...overrides,
  };
}

describe('Pact interaction verification adapter', () => {
  it('promotes only a verified response mismatch bound to exact consumer, provider, revision, and interaction', () => {
    const result = evaluatePactInteractionVerification(makeInput());

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
    expect(result.records).toEqual([
      {
        id: 'pact-result-1',
        consumer: 'checkout-web',
        provider: 'orders-api',
        contractRevision: 'rev-2026-12-01',
        interactionId: 'get-order-200',
        status: 'response_mismatch',
        classification: 'verified_response_mismatch',
        matchedFindingId: 'finding-1',
      },
    ]);
    expect(result.summary).toContain('CI evidence matches at least one supplied finding.');
  });

  it('distinguishes two consumers with identical interaction descriptions', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        results: [
          {
            ...baseResult,
            id: 'other-consumer-mismatch',
            consumer: 'mobile-app',
            description: 'get order by id',
            status: 'response_mismatch',
          },
          {
            ...baseResult,
            id: 'matching-consumer-passed',
            consumer: 'checkout-web',
            description: 'get order by id',
            status: 'passed',
          },
        ],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
    expect(result.records).toEqual([
      {
        id: 'other-consumer-mismatch',
        consumer: 'mobile-app',
        provider: 'orders-api',
        contractRevision: 'rev-2026-12-01',
        interactionId: 'get-order-200',
        status: 'response_mismatch',
        classification: 'unrelated_failed_contract',
        matchedFindingId: null,
      },
      {
        id: 'matching-consumer-passed',
        consumer: 'checkout-web',
        provider: 'orders-api',
        contractRevision: 'rev-2026-12-01',
        interactionId: 'get-order-200',
        status: 'passed',
        classification: 'passed',
        matchedFindingId: 'finding-1',
      },
    ]);
  });

  it('does not promote when contract revision does not match the association', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        results: [{ ...baseResult, contractRevision: 'rev-older-contract' }],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
    expect(result.records[0]).toMatchObject({
      classification: 'unrelated_failed_contract',
      matchedFindingId: null,
    });
    expect(result.summary).toContain('matches none of the supplied findings');
  });

  it('distinguishes verified response mismatch from pending interactions, setup failures, and unrelated failed contracts', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        findings: [
          { id: 'finding-1', evidenceLevel: 'static_tool' },
          { id: 'finding-2', evidenceLevel: 'static_tool' },
          { id: 'finding-3', evidenceLevel: 'static_tool' },
        ],
        associations: [
          baseAssociation,
          { ...baseAssociation, findingId: 'finding-2', interactionId: 'create-order-201' },
          { ...baseAssociation, findingId: 'finding-3', interactionId: 'cancel-order-204' },
        ],
        results: [
          { ...baseResult, id: 'verified', status: 'response_mismatch' },
          {
            ...baseResult,
            id: 'pending-int',
            interactionId: 'create-order-201',
            status: 'pending',
          },
          {
            ...baseResult,
            id: 'setup-err',
            interactionId: 'cancel-order-204',
            status: 'setup_failure',
          },
          {
            ...baseResult,
            id: 'unrelated',
            provider: 'billing-api',
            interactionId: 'get-invoice-200',
            status: 'response_mismatch',
          },
        ],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-2',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
      {
        id: 'finding-3',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
    expect(result.records.map((record) => record.classification)).toEqual([
      'verified_response_mismatch',
      'pending',
      'setup_failure',
      'unrelated_failed_contract',
    ]);
    expect(result.records.map((record) => record.matchedFindingId)).toEqual([
      'finding-1',
      null,
      null,
      null,
    ]);
  });

  it('keeps passed and skipped interactions from promoting findings while recording the match', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        findings: [
          { id: 'finding-1', evidenceLevel: 'static_tool' },
          { id: 'finding-2', evidenceLevel: 'static_tool' },
        ],
        associations: [
          baseAssociation,
          { ...baseAssociation, findingId: 'finding-2', interactionId: 'list-orders-200' },
        ],
        results: [
          { ...baseResult, id: 'passed-1', status: 'passed' },
          {
            ...baseResult,
            id: 'skipped-1',
            interactionId: 'list-orders-200',
            status: 'skipped',
          },
        ],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-2',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
    expect(result.records.map((record) => record.classification)).toEqual(['passed', 'skipped']);
  });

  it('promotes only one matching failure among several findings', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        findings: [
          { id: 'finding-1', evidenceLevel: 'model_inferred' },
          { id: 'finding-2', evidenceLevel: 'static_tool' },
          { id: 'finding-3', evidenceLevel: 'runtime_verified' },
        ],
        associations: [
          baseAssociation,
          { ...baseAssociation, findingId: 'finding-2', interactionId: 'delete-order-204' },
        ],
        results: [
          { ...baseResult, id: 'match-fail', status: 'response_mismatch' },
          {
            ...baseResult,
            id: 'other-pass',
            interactionId: 'delete-order-204',
            status: 'passed',
          },
          {
            ...baseResult,
            id: 'other-fail',
            contractRevision: 'rev-unrelated',
            status: 'response_mismatch',
          },
        ],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-2',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-3',
        evidenceLevel: 'runtime_verified',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
  });

  it('rejects conflicting repeated results for the same interaction identity', () => {
    expect(() =>
      evaluatePactInteractionVerification(
        makeInput({
          results: [
            { ...baseResult, id: 'run-1', status: 'passed' },
            { ...baseResult, id: 'run-2', status: 'response_mismatch' },
          ],
        }),
      ),
    ).toThrow(/Conflicting Pact verification results/);
  });

  it('allows consistent repeated results with distinct IDs', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        results: [
          { ...baseResult, id: 'run-1', status: 'response_mismatch' },
          { ...baseResult, id: 'run-2', status: 'response_mismatch' },
        ],
      }),
    );

    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.records).toHaveLength(2);
  });

  it('rejects missing or false caller attestation for scope and execution', () => {
    expect(() =>
      evaluatePactInteractionVerification(
        makeInput({
          attestation: { scopeVerified: false, executionVerified: true } as never,
        }),
      ),
    ).toThrow();
    expect(() =>
      evaluatePactInteractionVerification(
        makeInput({
          attestation: { scopeVerified: true, executionVerified: false } as never,
        }),
      ),
    ).toThrow();
    expect(() =>
      evaluatePactInteractionVerification({
        scope,
        complete: true,
        findings: [baseFinding],
        associations: [baseAssociation],
        results: [baseResult],
      } as never),
    ).toThrow();
  });

  it('rejects stale head SHA, wrong repository, and wrong installation on results and associations', () => {
    const staleHead = 'b'.repeat(40);
    for (const bad of [
      { ...baseResult, headSha: staleHead },
      { ...baseResult, repositoryId: 99 },
      { ...baseResult, installationId: 99 },
    ]) {
      expect(() => evaluatePactInteractionVerification(makeInput({ results: [bad] }))).toThrow(
        /scope mismatch/i,
      );
    }

    for (const badAssoc of [
      { ...baseAssociation, headSha: staleHead },
      { ...baseAssociation, repositoryId: 99 },
      { ...baseAssociation, installationId: 99 },
    ]) {
      expect(() =>
        evaluatePactInteractionVerification(makeInput({ associations: [badAssoc] })),
      ).toThrow(/scope mismatch/i);
    }
  });

  it('rejects request and response body fields and never emits them in results', () => {
    const secret = 'SENTINEL-PRIVATE-PAYLOAD';
    for (const extra of [
      { requestBody: { token: secret } },
      { responseBody: { ssn: secret } },
      { request: { body: secret } },
      { response: { body: secret } },
      { body: secret },
    ]) {
      expect(() =>
        evaluatePactInteractionVerification(
          makeInput({ results: [{ ...baseResult, ...extra } as never] }),
        ),
      ).toThrow();
    }

    const clean = evaluatePactInteractionVerification(makeInput());
    expect(JSON.stringify(clean)).not.toContain('requestBody');
    expect(JSON.stringify(clean)).not.toContain('responseBody');
    expect(JSON.stringify(clean)).not.toContain('description');
  });

  it('reports empty evidence messaging on both card and summary', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        results: [],
      }),
    );

    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'No CI evidence is available for this head.',
      },
    ]);
    expect(result.summary).toBe('No CI evidence is available for this head.');
    expect(result.records).toEqual([]);
  });

  it('rejects incomplete snapshots, duplicate IDs, duplicate associations, and unknown finding bindings', () => {
    expect(() =>
      evaluatePactInteractionVerification(makeInput({ complete: false as never, results: [] })),
    ).toThrow();

    expect(() =>
      evaluatePactInteractionVerification(makeInput({ results: [baseResult, baseResult] })),
    ).toThrow(/Duplicate Pact verification result ID/);

    expect(() =>
      evaluatePactInteractionVerification(
        makeInput({
          associations: [baseAssociation, baseAssociation],
        }),
      ),
    ).toThrow(/Duplicate Pact interaction association/);

    expect(() =>
      evaluatePactInteractionVerification(
        makeInput({
          associations: [{ ...baseAssociation, findingId: 'missing-finding' }],
        }),
      ),
    ).toThrow(/unknown finding/i);
  });

  it('uses exact opaque identity matching without trimming or ignoring provider', () => {
    const result = evaluatePactInteractionVerification(
      makeInput({
        results: [
          { ...baseResult, id: 'wrong-provider', provider: 'payments-api' },
          { ...baseResult, id: 'padded-consumer', consumer: ' checkout-web ' },
        ],
      }),
    );

    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.records.every((r) => r.classification === 'unrelated_failed_contract')).toBe(
      true,
    );
  });
});
