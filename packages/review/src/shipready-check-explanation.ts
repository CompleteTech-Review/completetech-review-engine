import { z } from 'zod';
import { sanitizePublishedText, ShipReadySummarySchema, type ShipReadySummary } from '@ctr/core';
import type { ShipReadyCheckBinding } from './shipready-check-snapshot.js';
import {
  assessRequiredChecksWithHeadRevalidation,
  type ShipReadyHeadRevalidationReaders,
} from './shipready-head-revalidation.js';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
} from './shipready-rule-revalidation.js';

const RequiredCheckStatusSchema = z.enum(['ready', 'blocked', 'pending', 'unknown']);
const RequiredCheckItemStatusSchema = z.enum(['passed', 'failed', 'pending', 'missing', 'unknown']);

export const ShipReadyCheckEntrySchema = z
  .object({
    context: z.string(),
    integrationId: z.number().int().positive().safe().nullable(),
    rulesetId: z.number().int().positive().safe(),
    rulesetSourceType: z.string(),
    rulesetSource: z.string(),
    status: RequiredCheckItemStatusSchema,
  })
  .strict();
export type ShipReadyCheckEntry = z.infer<typeof ShipReadyCheckEntrySchema>;

/** Separate sanitized required-check explanation alongside an unchanged ShipReadySummary. */
export const ShipReadyCheckExplanationSchema = z
  .object({
    summary: ShipReadySummarySchema,
    requiredChecks: z
      .object({
        status: RequiredCheckStatusSchema,
        narrative: z.string(),
        missingOrFailed: z.array(z.string()),
        pending: z.array(z.string()),
        uncertain: z.array(z.string()),
        checks: z.array(ShipReadyCheckEntrySchema),
      })
      .strict(),
  })
  .strict();
export type ShipReadyCheckExplanation = z.infer<typeof ShipReadyCheckExplanationSchema>;

const UNAVAILABLE_COVERAGE_DETAIL =
  'Required check coverage is unavailable or binding changed during revalidation; missing checks cannot be determined.';

const safe = (text: string): string => sanitizePublishedText(text, { singleLine: true });

function integrationLabel(integrationId: number | null): string {
  return integrationId === null ? 'any integration' : `integration ${integrationId}`;
}

function formatCheckEntry(entry: ShipReadyCheckEntry): string {
  return `${entry.status} required check: ${entry.context} (${integrationLabel(entry.integrationId)}, ruleset ${entry.rulesetId}, ${entry.rulesetSourceType} ${entry.rulesetSource})`;
}

function buildNarrative(
  status: z.infer<typeof RequiredCheckStatusSchema>,
  checks: readonly ShipReadyCheckEntry[],
): string {
  if (status === 'unknown' && checks.length === 0) {
    return `Required checks: unknown (${UNAVAILABLE_COVERAGE_DETAIL})`;
  }
  if (status === 'ready' && checks.length === 0) {
    return 'Required checks: ready (no required checks configured for the base branch).';
  }
  const counts = {
    missing: checks.filter((item) => item.status === 'missing').length,
    failed: checks.filter((item) => item.status === 'failed').length,
    pending: checks.filter((item) => item.status === 'pending').length,
    unknown: checks.filter((item) => item.status === 'unknown').length,
    passed: checks.filter((item) => item.status === 'passed').length,
  };
  const details: string[] = [];
  if (counts.missing > 0) details.push(`${counts.missing} missing`);
  if (counts.failed > 0) details.push(`${counts.failed} failed`);
  if (counts.pending > 0) details.push(`${counts.pending} pending`);
  if (counts.unknown > 0) details.push(`${counts.unknown} uncertain`);
  if (details.length === 0) {
    return `Required checks: ${status} (${counts.passed} passed).`;
  }
  return `Required checks: ${status} (${details.join(', ')}).`;
}

type RequiredCheckAssessment = Awaited<ReturnType<typeof assessRequiredChecksWithHeadRevalidation>>;

function formatExplanation(
  validatedSummary: ShipReadySummary,
  assessment: RequiredCheckAssessment,
): ShipReadyCheckExplanation {
  const checks: ShipReadyCheckEntry[] = assessment.checks.map((item) => ({
    context: safe(item.requirement.context),
    integrationId: item.requirement.integrationId,
    rulesetId: item.requirement.rulesetId,
    rulesetSourceType: safe(item.requirement.rulesetSourceType),
    rulesetSource: safe(item.requirement.rulesetSource),
    status: item.status,
  }));

  const missingOrFailed = checks
    .filter((item) => item.status === 'missing' || item.status === 'failed')
    .map(formatCheckEntry);
  const pending = checks.filter((item) => item.status === 'pending').map(formatCheckEntry);
  const uncertain =
    assessment.status === 'unknown' && checks.length === 0
      ? [UNAVAILABLE_COVERAGE_DETAIL]
      : checks.filter((item) => item.status === 'unknown').map(formatCheckEntry);

  return ShipReadyCheckExplanationSchema.parse({
    summary: validatedSummary,
    requiredChecks: {
      status: assessment.status,
      narrative: buildNarrative(assessment.status, checks),
      missingOrFailed,
      pending,
      uncertain,
      checks,
    },
  });
}

/**
 * Assess required checks with head revalidation and present them alongside a
 * validated ShipReadySummary without modifying the summary's computed decision.
 */
export async function explainShipReadyWithRequiredChecks(
  summary: ShipReadySummary,
  binding: ShipReadyCheckBinding,
  readers: ShipReadyHeadRevalidationReaders,
): Promise<ShipReadyCheckExplanation> {
  const validatedSummary = ShipReadySummarySchema.parse(summary);
  const assessment = await assessRequiredChecksWithHeadRevalidation(binding, readers);
  return formatExplanation(validatedSummary, assessment);
}

/**
 * Assess required checks with repeatable rule and head revalidation, then
 * present them alongside a validated ShipReadySummary without modifying the
 * summary's computed decision.
 */
export async function explainShipReadyWithRevalidatedRequiredChecks(
  summary: ShipReadySummary,
  binding: ShipReadyCheckBinding,
  readers: ShipReadyRuleRevalidationReaders,
): Promise<ShipReadyCheckExplanation> {
  const validatedSummary = ShipReadySummarySchema.parse(summary);
  const assessment = await assessRequiredChecksWithRuleRevalidation(binding, readers);
  return formatExplanation(validatedSummary, assessment);
}
