import {
  RecoveryGuardFindingSchema,
  ReleaseGuardFindingSchema,
  SignalWatchFindingSchema,
  buildRecoveryGuardPrompt,
  buildReleaseGuardPrompt,
  buildSignalWatchPrompt,
} from '@ctr/core';
import { z } from 'zod';

const signalWatchFields = z.object({
  findingType: z.enum(['missing-telemetry', 'untraceable-error', 'inadequate-alert']),
  signal: z.string(),
});
const releaseGuardFields = z.object({
  findingType: z.enum(['breaking-change', 'versioning-error', 'rollout-risk']),
  affectedSurface: z.string(),
});
const recoveryGuardFields = z.object({
  findingType: z.enum(['unrecoverable-backup', 'rpo-rto-gap', 'missing-recovery-procedure']),
  recoveryTarget: z.string(),
});

function suffixFrom(prompt: (context: string) => readonly { content: string }[]) {
  return (context: string): string => prompt(context).at(-1)!.content;
}

function parseRows<T>(schema: z.ZodType<T>, findings: unknown): T[] {
  return z.array(schema).parse(findings);
}

/** Offline prompt and output contracts; the shared stage registry does not consume these. */
export const releaseOperationsContracts = {
  'signal-watch': {
    rubricRef: { key: 'signal-watch-review-rubric', version: '0.1.0' },
    suffix: suffixFrom(buildSignalWatchPrompt),
    fields: signalWatchFields,
    wire: z.array(signalWatchFields),
    parse: (findings: unknown) => parseRows(SignalWatchFindingSchema, findings),
  },
  'release-guard': {
    rubricRef: { key: 'release-guard-review-rubric', version: '0.1.0' },
    suffix: suffixFrom(buildReleaseGuardPrompt),
    fields: releaseGuardFields,
    wire: z.array(releaseGuardFields),
    parse: (findings: unknown) => parseRows(ReleaseGuardFindingSchema, findings),
  },
  'recovery-guard': {
    rubricRef: { key: 'recovery-guard-review-rubric', version: '0.1.0' },
    suffix: suffixFrom(buildRecoveryGuardPrompt),
    fields: recoveryGuardFields,
    wire: z.array(recoveryGuardFields),
    parse: (findings: unknown) => parseRows(RecoveryGuardFindingSchema, findings),
  },
} as const;
