import {
  DataGuardFindingSchema,
  DataStewardFindingSchema,
  buildDataGuardPrompt,
  buildDataStewardPrompt,
} from '@ctr/core';
import { z } from 'zod';

const DataGuardWireFields = z
  .object({
    findingType: z.enum([
      'unsafe-migration',
      'missing-constraint',
      'query-defect',
      'rollback-concern',
    ]),
    recommendation: z.string(),
  })
  .strict();

const DataStewardWireFields = z
  .object({
    findingType: z.enum(['data-quality-defect', 'retention-gap', 'incomplete-deletion']),
    dataEvidence: z.string(),
  })
  .strict();

function parseRows<T>(schema: z.ZodType<T>, findings: unknown): T[] {
  if (!Array.isArray(findings)) throw new TypeError('findings must be an array');
  return findings.map((finding) => schema.parse(finding));
}

/** Registry-local bindings for existing core review contracts. */
export const DATA_INTEGRITY_CONTRACTS = Object.freeze({
  'data-guard': {
    rubricRef: { key: 'data-guard-review-rubric', version: '0.1.0' },
    suffix(context: string) {
      return buildDataGuardPrompt(context).slice(2);
    },
    fields: DataGuardWireFields,
    parse(findings: unknown) {
      return parseRows(DataGuardFindingSchema, findings);
    },
  },
  'data-steward': {
    rubricRef: { key: 'data-steward-review-rubric', version: '0.1.0' },
    suffix(context: string) {
      return buildDataStewardPrompt(context).slice(1);
    },
    fields: DataStewardWireFields,
    parse(findings: unknown) {
      return parseRows(DataStewardFindingSchema, findings);
    },
  },
} as const);
