import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { evaluateDocSmithCi } from './docsmith-ci.js';

const scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const location = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(512)
    .refine(
      (value) =>
        !value.startsWith('/') &&
        !value.includes('\\') &&
        value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
        [...value].every((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && code !== 127;
        }),
    ),
  line: z.number().int().positive().safe(),
});
const identity = z.string().min(1).max(200).regex(/\S/);
const status = z.enum([
  'broken',
  'passed',
  'skipped-domain',
  'transient-timeout',
  'restricted-resource',
  'unresolved-redirect',
]);
const inputSchema = z.strictObject({
  scope,
  inventoryAvailable: z.boolean(),
  findings: z
    .array(
      z.strictObject({
        id: identity,
        evidenceLevel: EvidenceLevelSchema,
        source: location,
        destinationId: identity,
      }),
    )
    .max(1000),
  checks: z
    .array(
      z.strictObject({
        installationId: scope.shape.installationId,
        repositoryId: scope.shape.repositoryId,
        headSha: scope.shape.headSha,
        findingId: identity,
        source: z.enum(['static_tool', 'test', 'runtime']),
        sourcePath: location.shape.path,
        sourceLine: location.shape.line,
        destinationId: identity,
        status,
      }),
    )
    .max(2000),
});
export type DocSmithExternalLinkResultsInput = z.input<typeof inputSchema>;

const label = (value: z.infer<typeof status>) => (value === 'broken' ? 'verified-broken' : value);

/** Projects caller-normalized, trusted external link check results without fetching links. */
export function evaluateDocSmithExternalLinkResults(input: DocSmithExternalLinkResultsInput) {
  const parsed = inputSchema.parse(input);
  const ids = new Set(parsed.findings.map(({ id }) => id));
  if (ids.size !== parsed.findings.length) throw new Error('duplicate finding id');
  for (const check of parsed.checks) {
    if (
      check.installationId !== parsed.scope.installationId ||
      check.repositoryId !== parsed.scope.repositoryId ||
      check.headSha !== parsed.scope.headSha
    )
      throw new Error('external link evidence scope mismatch');
  }
  if (!parsed.inventoryAvailable && parsed.checks.length > 0) {
    throw new Error('unavailable external link inventory has checks');
  }

  const cards = parsed.findings.map((finding) => {
    const matches = parsed.inventoryAvailable
      ? parsed.checks.filter(
          (check) =>
            check.findingId === finding.id &&
            check.sourcePath === finding.source.path &&
            check.sourceLine === finding.source.line &&
            check.destinationId === finding.destinationId,
        )
      : [];
    const unique = [
      ...new Map(
        matches.map((match) => {
          const result = label(match.status);
          return [`${result}:${match.source}`, { status: result, source: match.source }];
        }),
      ).values(),
    ];
    const base = evaluateDocSmithCi({
      scope: parsed.scope,
      complete: true,
      findings: [{ id: finding.id, evidenceLevel: finding.evidenceLevel }],
      evidence: matches
        .filter(({ status: result }) => result === 'broken')
        .map((check) => ({
          ...parsed.scope,
          tool: 'external-link-check' as const,
          tier: 1 as const,
          source: check.source,
          outcome: 'failed' as const,
          findingId: finding.id,
        })),
    }).cards[0]!;
    return {
      ...base,
      externalLinkResults: parsed.inventoryAvailable
        ? unique
        : [{ status: 'inventory-unavailable' as const }],
      ciEvidence: !parsed.inventoryAvailable
        ? 'External link evidence availability is unknown.'
        : parsed.checks.length === 0
          ? 'No external link evidence available.'
          : matches.length === 0
            ? 'No matching external link evidence for this finding.'
            : 'Matching external link evidence available.',
      evidenceLevel:
        // External link checks are static observations and cannot establish runtime verification.
        EVIDENCE_RANK[base.evidenceLevel] > EVIDENCE_RANK[finding.evidenceLevel] &&
        matches.every(({ source }) => source === 'static_tool')
          ? finding.evidenceLevel
          : base.evidenceLevel,
    };
  });
  const summary = !parsed.inventoryAvailable
    ? 'External link evidence availability is unknown.'
    : parsed.checks.length === 0
      ? 'No external link evidence available.'
      : 'External link evidence available.';
  return { cards, summary };
}
