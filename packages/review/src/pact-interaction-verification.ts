import { z } from 'zod';
import { evaluateApiShieldCi } from './api-shield-ci.js';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});

const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const Id = z.string().min(1).max(200).regex(/\S/u);
const Description = z.string().min(1).max(500).regex(/\S/u);

const PactStatus = z.enum(['response_mismatch', 'passed', 'skipped', 'pending', 'setup_failure']);

const Attestation = z.strictObject({
  scopeVerified: z.literal(true),
  executionVerified: z.literal(true),
});

const Finding = z.strictObject({
  id: Id,
  evidenceLevel: Level,
});

const Association = Scope.extend({
  findingId: Id,
  consumer: Id,
  provider: Id,
  contractRevision: Id,
  interactionId: Id,
  tier: z.union([z.literal(1), z.literal(2)]).optional(),
});

const PactResult = Scope.extend({
  id: Id,
  consumer: Id,
  provider: Id,
  contractRevision: Id,
  interactionId: Id,
  description: Description.optional(),
  status: PactStatus,
});

const Input = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  attestation: Attestation,
  findings: z.array(Finding).max(1000),
  associations: z.array(Association).max(1000),
  results: z.array(PactResult).max(2000),
});

export type PactInteractionVerificationInput = z.input<typeof Input>;

export type PactRecordClassification =
  | 'verified_response_mismatch'
  | 'unrelated_failed_contract'
  | 'pending'
  | 'setup_failure'
  | 'passed'
  | 'skipped';

export interface PactVerificationRecordSummary {
  readonly id: string;
  readonly consumer: string;
  readonly provider: string;
  readonly contractRevision: string;
  readonly interactionId: string;
  readonly status: z.infer<typeof PactStatus>;
  readonly classification: PactRecordClassification;
  readonly matchedFindingId: string | null;
}

export interface PactInteractionVerificationResult {
  readonly findings: ReturnType<typeof evaluateApiShieldCi>['findings'];
  readonly summary: string;
  readonly records: readonly PactVerificationRecordSummary[];
}

function sameScope(left: z.infer<typeof Scope>, right: z.infer<typeof Scope>): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function interactionKey(identity: {
  consumer: string;
  provider: string;
  contractRevision: string;
  interactionId: string;
}): string {
  return JSON.stringify([
    identity.consumer,
    identity.provider,
    identity.contractRevision,
    identity.interactionId,
  ]);
}

/**
 * Offline Pact-specific adapter for normalized provider verification results.
 * The caller must independently authenticate the scope, attest execution, and
 * supply current review associations binding each finding to an exact
 * (consumer, provider, contractRevision, interactionId) identity. Request and
 * response bodies are rejected by strict input parsing and never emitted.
 */
export function evaluatePactInteractionVerification(
  input: PactInteractionVerificationInput,
): PactInteractionVerificationResult {
  const snapshot = Input.parse(input);
  const findingIds = new Set(snapshot.findings.map((finding) => finding.id));
  if (findingIds.size !== snapshot.findings.length) {
    throw new TypeError('Duplicate finding ID');
  }

  const associationByKey = new Map<string, z.infer<typeof Association>>();
  for (const association of snapshot.associations) {
    if (!sameScope(association, snapshot.scope)) {
      throw new TypeError('Pact association scope mismatch');
    }
    if (!findingIds.has(association.findingId)) {
      throw new TypeError('Pact association references unknown finding');
    }
    const key = interactionKey(association);
    if (associationByKey.has(key)) {
      throw new TypeError('Duplicate Pact interaction association');
    }
    associationByKey.set(key, association);
  }

  const resultIds = new Set<string>();
  const statusByKey = new Map<string, z.infer<typeof PactStatus>>();
  const records: PactVerificationRecordSummary[] = [];
  const evidence: Parameters<typeof evaluateApiShieldCi>[0]['evidence'] = [];

  for (const record of snapshot.results) {
    if (!sameScope(record, snapshot.scope)) {
      throw new TypeError('Pact verification scope mismatch');
    }
    if (resultIds.has(record.id)) {
      throw new TypeError('Duplicate Pact verification result ID');
    }
    resultIds.add(record.id);

    const key = interactionKey(record);
    const previousStatus = statusByKey.get(key);
    if (previousStatus !== undefined && previousStatus !== record.status) {
      throw new TypeError('Conflicting Pact verification results for interaction');
    }
    statusByKey.set(key, record.status);

    const association = associationByKey.get(key);
    let classification: PactRecordClassification;
    let outcome: 'failed' | 'passed' | 'skipped';
    let matchedFindingId: string | null;

    switch (record.status) {
      case 'response_mismatch':
        if (association !== undefined) {
          classification = 'verified_response_mismatch';
          outcome = 'failed';
          matchedFindingId = association.findingId;
        } else {
          classification = 'unrelated_failed_contract';
          outcome = 'failed';
          matchedFindingId = null;
        }
        break;
      case 'pending':
        classification = 'pending';
        outcome = 'skipped';
        matchedFindingId = null;
        break;
      case 'setup_failure':
        classification = 'setup_failure';
        outcome = 'skipped';
        matchedFindingId = null;
        break;
      case 'passed':
        classification = 'passed';
        outcome = 'passed';
        matchedFindingId = association?.findingId ?? null;
        break;
      case 'skipped':
        classification = 'skipped';
        outcome = 'skipped';
        matchedFindingId = association?.findingId ?? null;
        break;
    }

    records.push({
      id: record.id,
      consumer: record.consumer,
      provider: record.provider,
      contractRevision: record.contractRevision,
      interactionId: record.interactionId,
      status: record.status,
      classification,
      matchedFindingId,
    });

    evidence.push({
      installationId: record.installationId,
      repositoryId: record.repositoryId,
      headSha: record.headSha,
      id: record.id,
      tool: 'pact',
      tier: association?.tier ?? 1,
      source: 'test',
      outcome,
      matchedFindingId,
    });
  }

  const evaluation = evaluateApiShieldCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings,
    evidence,
  });

  return {
    findings: evaluation.findings,
    summary: evaluation.summary,
    records,
  };
}
