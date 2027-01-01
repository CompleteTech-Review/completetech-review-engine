import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { evaluateDocSmithExternalLinkResults } from './docsmith-external-link-results.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});

const locationSchema = z.strictObject({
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

const identitySchema = z.string().min(1).max(200).regex(/\S/);

const statusSchema = z.enum([
  'broken',
  'passed',
  'skipped-domain',
  'transient-timeout',
  'restricted-resource',
  'unresolved-redirect',
]);

const inputSchema = z.strictObject({
  scope: scopeSchema,
  inventoryAvailable: z.boolean(),
  occurrences: z
    .array(
      z.strictObject({
        id: identitySchema,
        evidenceLevel: EvidenceLevelSchema,
        source: locationSchema,
        destinationId: identitySchema,
      }),
    )
    .max(1000),
  checks: z
    .array(
      z.strictObject({
        installationId: scopeSchema.shape.installationId,
        repositoryId: scopeSchema.shape.repositoryId,
        headSha: scopeSchema.shape.headSha,
        checkId: identitySchema,
        source: z.enum(['static_tool', 'test', 'runtime']),
        destinationId: identitySchema,
        status: statusSchema,
      }),
    )
    .max(2000),
  associations: z
    .array(
      z.strictObject({
        installationId: scopeSchema.shape.installationId,
        repositoryId: scopeSchema.shape.repositoryId,
        headSha: scopeSchema.shape.headSha,
        checkId: identitySchema,
        occurrenceId: identitySchema,
        sourcePath: locationSchema.shape.path,
        sourceLine: locationSchema.shape.line,
        destinationId: identitySchema,
      }),
    )
    .max(4000),
});

export type DocSmithLinkOccurrenceCoverageInput = z.input<typeof inputSchema>;

function matchesScope(
  expected: z.infer<typeof scopeSchema>,
  actual: z.infer<typeof scopeSchema>,
): boolean {
  return (
    actual.installationId === expected.installationId &&
    actual.repositoryId === expected.repositoryId &&
    actual.headSha === expected.headSha
  );
}

/**
 * Accounts for repeated documentation occurrences of the same external destination
 * using explicit, head-bound check-to-occurrence associations. Only verified exact
 * matches are projected into evaluateDocSmithExternalLinkResults; no URLs are fetched.
 */
export function evaluateDocSmithLinkOccurrenceCoverage(input: DocSmithLinkOccurrenceCoverageInput) {
  const parsed = inputSchema.parse(input);

  const occurrencesById = new Map<string, (typeof parsed.occurrences)[number]>();
  for (const occurrence of parsed.occurrences) {
    if (occurrencesById.has(occurrence.id)) {
      throw new Error('duplicate occurrence id');
    }
    occurrencesById.set(occurrence.id, occurrence);
  }

  const checksById = new Map<string, (typeof parsed.checks)[number]>();
  for (const check of parsed.checks) {
    if (!matchesScope(parsed.scope, check)) {
      throw new Error('external link check scope mismatch');
    }
    if (checksById.has(check.checkId)) {
      throw new Error('duplicate check id');
    }
    checksById.set(check.checkId, check);
  }

  for (const association of parsed.associations) {
    if (!matchesScope(parsed.scope, association)) {
      throw new Error('external link association scope mismatch');
    }
  }

  if (!parsed.inventoryAvailable && (parsed.checks.length > 0 || parsed.associations.length > 0)) {
    throw new Error('unavailable external link inventory has checks or associations');
  }

  const projectedChecks: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    source: 'static_tool' | 'test' | 'runtime';
    sourcePath: string;
    sourceLine: number;
    destinationId: string;
    status: z.infer<typeof statusSchema>;
  }> = [];

  let ignoredAssociations = 0;
  if (parsed.inventoryAvailable) {
    for (const association of parsed.associations) {
      const check = checksById.get(association.checkId);
      const occurrence = occurrencesById.get(association.occurrenceId);
      if (
        !check ||
        !occurrence ||
        association.sourcePath !== occurrence.source.path ||
        association.sourceLine !== occurrence.source.line ||
        association.destinationId !== occurrence.destinationId ||
        check.destinationId !== occurrence.destinationId
      ) {
        ignoredAssociations += 1;
        continue;
      }
      projectedChecks.push({
        ...parsed.scope,
        findingId: occurrence.id,
        source: check.source,
        sourcePath: occurrence.source.path,
        sourceLine: occurrence.source.line,
        destinationId: occurrence.destinationId,
        status: check.status,
      });
    }
  }

  const projection = evaluateDocSmithExternalLinkResults({
    scope: parsed.scope,
    inventoryAvailable: parsed.inventoryAvailable,
    findings: parsed.occurrences,
    checks: projectedChecks,
  });

  const outcomes = {
    broken: 0,
    transient: 0,
    restricted: 0,
    skippedDomain: 0,
    unresolvedRedirect: 0,
    passed: 0,
  };
  const unobservedOccurrenceIds: string[] = [];
  let observedOccurrences = 0;

  const cards = projection.cards.map((card) => {
    if (!parsed.inventoryAvailable) {
      return {
        ...card,
        occurrenceStatus: 'inventory-unavailable' as const,
      };
    }

    const statuses = new Set(card.externalLinkResults.map((entry) => entry.status));
    if (statuses.size === 0) {
      unobservedOccurrenceIds.push(card.id);
      return {
        ...card,
        occurrenceStatus: 'unobserved' as const,
      };
    }

    observedOccurrences += 1;
    if (statuses.has('verified-broken')) outcomes.broken += 1;
    if (statuses.has('transient-timeout')) outcomes.transient += 1;
    if (statuses.has('restricted-resource')) outcomes.restricted += 1;
    if (statuses.has('skipped-domain')) outcomes.skippedDomain += 1;
    if (statuses.has('unresolved-redirect')) outcomes.unresolvedRedirect += 1;
    if (statuses.has('passed')) outcomes.passed += 1;

    return {
      ...card,
      occurrenceStatus: 'observed' as const,
    };
  });

  const status = !parsed.inventoryAvailable
    ? ('inventory-unavailable' as const)
    : projectedChecks.length === 0
      ? ('empty' as const)
      : ('evaluated' as const);

  return {
    cards,
    summary: projection.summary,
    coverage: {
      status,
      occurrenceCount: parsed.occurrences.length,
      observedOccurrences,
      unobservedOccurrences: parsed.inventoryAvailable ? unobservedOccurrenceIds.length : 0,
      unobservedOccurrenceIds: parsed.inventoryAvailable ? unobservedOccurrenceIds : [],
      ignoredAssociations,
      outcomes,
    },
  };
}
