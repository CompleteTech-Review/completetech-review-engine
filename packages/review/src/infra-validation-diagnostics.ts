import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const tool = z.enum(['terraform-validate', 'opentofu-validate']);
const scopeSchema = z.strictObject({
  tenantId: id,
  repositoryId: z.number().int().positive().safe(),
  installationId: z.number().int().positive().safe(),
  tool,
  headSha: sha,
});
const rangeSchema = z
  .strictObject({
    startLine: z.number().int().positive().safe(),
    startColumn: z.number().int().positive().safe(),
    endLine: z.number().int().positive().safe(),
    endColumn: z.number().int().positive().safe(),
  })
  .refine(
    ({ startLine, startColumn, endLine, endColumn }) =>
      endLine > startLine || (endLine === startLine && endColumn >= startColumn),
  );
const diagnosticSchema = z.strictObject({
  identity: id,
  severity: z.enum(['error', 'warning']),
  module: id,
  file: z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => value === value.trim() && !value.includes('\\')),
  range: rangeSchema,
});
const mappingSchema = scopeSchema.extend({
  identity: id,
  module: id,
  file: diagnosticSchema.shape.file,
  range: rangeSchema,
  findingId: id,
  reproduction: z.enum(['test-reproduced', 'unreproduced']),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  collection: z.enum(['complete', 'failed']),
  diagnostics: z.array(diagnosticSchema).max(1000),
  mappings: z.array(mappingSchema).max(1000),
});

function diagnosticMatches(
  diagnostic: z.infer<typeof diagnosticSchema>,
  mapping: z.infer<typeof mappingSchema>,
) {
  return (
    diagnostic.identity === mapping.identity &&
    diagnostic.module === mapping.module &&
    diagnostic.file === mapping.file &&
    diagnostic.range.startLine === mapping.range.startLine &&
    diagnostic.range.startColumn === mapping.range.startColumn &&
    diagnostic.range.endLine === mapping.range.endLine &&
    diagnostic.range.endColumn === mapping.range.endColumn
  );
}

/**
 * Assesses sanitized validator metadata against an independently supplied mapping.
 * The caller authorizes the scope and establishes mapping provenance and freshness.
 * Validation output alone never proves runtime execution or reproduces a finding.
 */
export function assessInfraSentryCi(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid InfraSentry validation diagnostic metadata');
  const { scope, finding, diagnostics, mappings, collection } = parsed.data;
  if (finding.headSha !== scope.headSha) throw new Error('InfraSentry validation scope mismatch');

  for (const mapping of mappings) {
    if (
      mapping.tenantId !== scope.tenantId ||
      mapping.repositoryId !== scope.repositoryId ||
      mapping.installationId !== scope.installationId ||
      mapping.tool !== scope.tool ||
      mapping.headSha !== scope.headSha
    ) {
      throw new Error('InfraSentry validation scope mismatch');
    }
  }

  const matches = mappings.filter(
    (mapping) =>
      mapping.findingId === finding.id &&
      mapping.reproduction === 'test-reproduced' &&
      diagnostics.some(
        (diagnostic) => diagnostic.severity === 'error' && diagnosticMatches(diagnostic, mapping),
      ),
  );
  const evidenceLevel =
    matches.length > 0 && EVIDENCE_RANK.test_reproduced > EVIDENCE_RANK[finding.evidenceLevel]
      ? 'test_reproduced'
      : finding.evidenceLevel;
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
  const warnings = diagnostics.length - errors;
  const card =
    collection === 'failed'
      ? 'Terraform/OpenTofu validation collection failed; diagnostic availability is unknown.'
      : diagnostics.length === 0
        ? 'No Terraform/OpenTofu validation diagnostics are available.'
        : `Terraform/OpenTofu validation reported ${errors} error(s) and ${warnings} warning(s).`;

  return {
    evidenceLevel,
    evidenceRefs: [...new Set(matches.map((mapping) => mapping.evidenceRef))].sort(),
    collection,
    diagnosticCounts: { errors, warnings },
    card,
    summary: card,
  };
}
