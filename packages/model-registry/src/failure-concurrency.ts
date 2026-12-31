import {
  RaceWatchFindingSchema,
  ResilienceGuardFindingSchema,
  buildRaceWatchPrompt,
  buildResilienceGuardPrompt,
} from '@ctr/core';
import { z } from 'zod';

const resilienceFields = {
  findingType: z.enum(['unhandled-failure', 'retry-storm', 'missing-timeout']),
  failureScenario: z.string(),
  recommendation: z.string(),
};

const raceFields = {
  findingType: z.enum(['race-condition', 'deadlock', 'ordering-risk', 'unsafe-synchronization']),
  concurrencyEvidence: z.string(),
};

const sharedWireFields = {
  id: z.string(),
  fingerprint: z.string(),
  agentId: z.enum(['resilience-guard', 'race-watch']),
  title: z.string(),
  body: z.string(),
  severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  confidence: z.number(),
  file: z.string(),
  line: z.number().optional(),
  status: z.enum(['open', 'resolved', 'dismissed', 'superseded', 'regressed']).optional(),
  headSha: z.string(),
};

function wireSchema(fields: typeof resilienceFields | typeof raceFields) {
  return z.object({
    findings: z.array(z.object({ ...sharedWireFields, ...fields })),
  });
}

/** Local prompt and output contracts; registration and provider activation live elsewhere. */
export const failureConcurrencyRubricContracts = {
  'resilience-guard': {
    rubricRef: { key: 'resilience-guard-review-rubric', version: '0.1.0' },
    suffix: (context: string) => buildResilienceGuardPrompt(context)[1].content,
    fields: resilienceFields,
    wireSchema: wireSchema(resilienceFields),
    domainSchema: ResilienceGuardFindingSchema,
    parse: (findings: unknown) => z.array(ResilienceGuardFindingSchema).parse(findings),
  },
  'race-watch': {
    rubricRef: { key: 'race-watch-review-rubric', version: '0.1.0' },
    suffix: (context: string) => buildRaceWatchPrompt(context)[1].content,
    fields: raceFields,
    wireSchema: wireSchema(raceFields),
    domainSchema: RaceWatchFindingSchema,
    parse: (findings: unknown) => z.array(RaceWatchFindingSchema).parse(findings),
  },
} as const;
