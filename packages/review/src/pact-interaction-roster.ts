import { z } from 'zod';
import {
  evaluatePactInteractionVerification,
  type PactInteractionVerificationInput,
  type PactInteractionVerificationResult,
} from './pact-interaction-verification.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Identity = z.strictObject({
  consumer: Id,
  provider: Id,
  contractRevision: Id,
  interactionId: Id,
});
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Verification = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  attestation: z.strictObject({
    scopeVerified: z.literal(true),
    executionVerified: z.literal(true),
  }),
  findings: z
    .array(
      z.strictObject({
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  associations: z
    .array(
      Identity.extend({
        ...Scope.shape,
        findingId: Id,
        tier: z.union([z.literal(1), z.literal(2)]).optional(),
      }),
    )
    .max(1000),
  results: z
    .array(
      Identity.extend({
        ...Scope.shape,
        id: Id,
        description: z.string().min(1).max(500).regex(/\S/u).optional(),
        status: z.enum(['response_mismatch', 'passed', 'skipped', 'pending', 'setup_failure']),
      }),
    )
    .max(2000),
});
const Input = z.strictObject({
  roster: z.array(Identity).max(2000),
  verification: Verification,
});

export type PactInteractionIdentity = z.infer<typeof Identity>;

export interface PactInteractionRosterCoverage {
  readonly complete: boolean;
  readonly missing: readonly PactInteractionIdentity[];
  readonly extra: readonly PactInteractionIdentity[];
  readonly repeated: readonly {
    readonly identity: PactInteractionIdentity;
    readonly resultIds: readonly string[];
  }[];
  readonly conflicting: readonly {
    readonly identity: PactInteractionIdentity;
    readonly statuses: readonly string[];
  }[];
}

export interface PactInteractionRosterResult {
  readonly coverage: PactInteractionRosterCoverage;
  readonly evaluation: PactInteractionVerificationResult | null;
}

function key(identity: PactInteractionIdentity): string {
  return JSON.stringify([
    identity.consumer,
    identity.provider,
    identity.contractRevision,
    identity.interactionId,
  ]);
}

function sameScope(left: z.infer<typeof Scope>, right: z.infer<typeof Scope>): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function compareIdentity(left: PactInteractionIdentity, right: PactInteractionIdentity): number {
  return key(left).localeCompare(key(right));
}

/**
 * Checks an independently supplied exact interaction roster before evaluating
 * normalized Pact results. Incomplete, extra, repeated, or conflicting
 * observations are returned as coverage diagnostics without invoking the
 * finding evaluator.
 */
export function evaluatePactInteractionRoster(input: {
  readonly roster: readonly PactInteractionIdentity[];
  readonly verification: PactInteractionVerificationInput;
}): PactInteractionRosterResult {
  const snapshot = Input.parse(input);
  const findingIds = new Set(snapshot.verification.findings.map(({ id }) => id));
  if (findingIds.size !== snapshot.verification.findings.length) {
    throw new TypeError('Duplicate finding ID');
  }

  const associationKeys = new Set<string>();
  for (const association of snapshot.verification.associations) {
    if (!sameScope(association, snapshot.verification.scope)) {
      throw new TypeError('Pact association scope mismatch');
    }
    if (!findingIds.has(association.findingId)) {
      throw new TypeError('Pact association references unknown finding');
    }
    const associationKey = key(association);
    if (associationKeys.has(associationKey)) {
      throw new TypeError('Duplicate Pact interaction association');
    }
    associationKeys.add(associationKey);
  }

  const expected = new Map<string, PactInteractionIdentity>();
  for (const identity of snapshot.roster) {
    const identityKey = key(identity);
    if (expected.has(identityKey)) throw new TypeError('Duplicate Pact roster interaction');
    expected.set(identityKey, identity);
  }

  const grouped = new Map<
    string,
    {
      identity: PactInteractionIdentity;
      results: PactInteractionVerificationInput['results'][number][];
    }
  >();
  const resultIds = new Set<string>();
  for (const result of snapshot.verification.results) {
    if (!sameScope(result, snapshot.verification.scope)) {
      throw new TypeError('Pact verification scope mismatch');
    }
    if (resultIds.has(result.id)) {
      throw new TypeError('Duplicate Pact verification result ID');
    }
    resultIds.add(result.id);
    const identity: PactInteractionIdentity = {
      consumer: result.consumer,
      provider: result.provider,
      contractRevision: result.contractRevision,
      interactionId: result.interactionId,
    };
    const identityKey = key(identity);
    const group = grouped.get(identityKey) ?? { identity, results: [] };
    group.results.push(result);
    grouped.set(identityKey, group);
  }

  const missing = [...expected]
    .filter(([identityKey]) => !grouped.has(identityKey))
    .map(([, identity]) => identity)
    .sort(compareIdentity);
  const extra = [...grouped]
    .filter(([identityKey]) => !expected.has(identityKey))
    .map(([, group]) => group.identity)
    .sort(compareIdentity);
  const repeated = [...grouped.values()]
    .filter(({ results }) => results.length > 1)
    .map(({ identity, results }) => ({
      identity,
      resultIds: results.map(({ id }) => id).sort(),
    }))
    .sort((left, right) => compareIdentity(left.identity, right.identity));
  const conflicting = [...grouped.values()]
    .map(({ identity, results }) => ({
      identity,
      statuses: [...new Set(results.map(({ status }) => status))].sort(),
    }))
    .filter(({ statuses }) => statuses.length > 1)
    .sort((left, right) => compareIdentity(left.identity, right.identity));

  const coverage: PactInteractionRosterCoverage = {
    complete: missing.length === 0 && extra.length === 0 && repeated.length === 0,
    missing,
    extra,
    repeated,
    conflicting,
  };
  if (!coverage.complete) return { coverage, evaluation: null };

  const verification = snapshot.verification;
  const sortedResults = [...verification.results].sort((left, right) => {
    const identityOrder = compareIdentity(left, right);
    return identityOrder || left.id.localeCompare(right.id);
  });
  return {
    coverage,
    evaluation: evaluatePactInteractionVerification({ ...verification, results: sortedResults }),
  };
}
