import { EvidenceLevelSchema } from '@ctr/core';
import { evaluateDocSmithCi } from './docsmith-ci.js';
import { z } from 'zod';

const headSha = z.string().regex(/^[a-f0-9]{40}$/);
const reviewScope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
});
const scope = reviewScope.extend({ headSha });
const evidence = scope.extend({
  tool: z.enum(['external-link-check', 'typedoc-build', 'sphinx-build', 'example-tests']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['static_tool', 'test', 'runtime']),
  outcome: z.enum(['failed', 'passed']),
  findingId: z.string().min(1).max(200).regex(/\S/).nullable(),
});
const inputSchema = z.strictObject({
  scope,
  complete: z.boolean(),
  findings: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(200).regex(/\S/),
        evidenceLevel: EvidenceLevelSchema,
        reviewScope,
        headSha,
      }),
    )
    .max(1000),
  evidence: z.array(evidence).max(2000),
});

/**
 * Projects a caller-trusted DocSmith snapshot whose findings independently carry
 * their review scope and head. This adapter does not authorize or authenticate them.
 */
export function evaluateDocSmithSnapshot(input: unknown) {
  const snapshot = inputSchema.parse(input);
  const ids = new Set(snapshot.findings.map(({ id }) => id));
  if (ids.size !== snapshot.findings.length) throw new Error('duplicate finding id');

  for (const finding of snapshot.findings) {
    if (
      finding.reviewScope.installationId !== snapshot.scope.installationId ||
      finding.reviewScope.repositoryId !== snapshot.scope.repositoryId ||
      finding.headSha !== snapshot.scope.headSha
    ) {
      throw new Error('DocSmith finding scope mismatch');
    }
  }
  for (const record of snapshot.evidence) {
    if (
      record.installationId !== snapshot.scope.installationId ||
      record.repositoryId !== snapshot.scope.repositoryId ||
      record.headSha !== snapshot.scope.headSha
    ) {
      throw new Error('DocSmith snapshot scope mismatch');
    }
  }

  if (!snapshot.complete) {
    return {
      cards: snapshot.findings.map(({ id, evidenceLevel }) => ({
        id,
        evidenceLevel,
        ciEvidence: 'CI evidence availability is unknown.',
      })),
      summary: 'CI evidence availability is unknown.',
    };
  }

  return evaluateDocSmithCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
    evidence: snapshot.evidence,
  });
}
