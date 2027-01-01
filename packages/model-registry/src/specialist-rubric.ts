import {
  buildSharedSpecialistPrefix,
  FindingSchema,
  TestPilotFindingSchema,
  testPilotPrompt,
  type AgentManifestV1,
  type Finding,
  type TestPilotFinding,
} from '@ctr/core';
import { ReviewFindingsSchema } from '@ctr/review';
import { z } from 'zod';

/**
 * Trusted server-owned selection of an offline specialist rubric contract.
 * Currently only TestPilot is supported; other keys fail before dispatch.
 */
export interface TrustedSpecialistRubricBinding {
  readonly key: 'test-pilot';
  readonly rubricRef: {
    readonly key: string;
    readonly version: string;
  };
}

// The registry compiler only accepts declarative schemas with no Zod checks.
// Build both envelopes from existing check-free primitives, then validate with
// FindingSchema or TestPilotFindingSchema after receiving the response.
const spec = ReviewFindingsSchema.shape.findings.element;
const text = spec.shape.rule;

const genericFindingEnvelope = spec
  .omit({
    rule: true,
    column: true,
    scope: true,
    discriminator: true,
    source: true,
  })
  .extend({
    id: text,
    fingerprint: text,
    agentId: text,
    evidenceLevel: text,
    status: text,
    headSha: text,
  });

const testPilotFindingEnvelope = genericFindingEnvelope.extend({
  kind: z.enum(['missing-test-scenario', 'weak-assertion', 'coverage-gap', 'flaky-test-risk']),
  scenario: text,
  recommendation: text,
});

export const GenericFindingsEnvelopeSchema = ReviewFindingsSchema.extend({
  findings: genericFindingEnvelope.array(),
});
export const TestPilotFindingsEnvelopeSchema = ReviewFindingsSchema.extend({
  findings: testPilotFindingEnvelope.array(),
});

export type GenericFindingsEnvelope = {
  findings: Array<{
    id: string;
    fingerprint: string;
    agentId: string;
    title: string;
    body: string;
    severity: 'blocker' | 'high' | 'medium' | 'low' | 'info';
    evidenceLevel: string;
    confidence: number;
    file: string;
    line?: number | undefined;
    status: string;
    headSha: string;
  }>;
};

export type TestPilotFindingsEnvelope = {
  findings: Array<
    GenericFindingsEnvelope['findings'][number] & {
      kind: 'missing-test-scenario' | 'weak-assertion' | 'coverage-gap' | 'flaky-test-risk';
      scenario: string;
      recommendation: string;
    }
  >;
};

export type SpecialistFindingsEnvelope = GenericFindingsEnvelope | TestPilotFindingsEnvelope;

const TEST_PILOT_FINDING_KEYS = new Set<PropertyKey>(Object.keys(TestPilotFindingSchema.shape));
const RUBRIC_KEYS = new Set<PropertyKey>(['key', 'rubricRef']);
const RUBRIC_REF_KEYS = new Set<PropertyKey>(['key', 'version']);

function hasOnlyKeys(value: object, allowed: ReadonlySet<PropertyKey>): boolean {
  return Reflect.ownKeys(value).every((key) => allowed.has(key));
}

export interface SpecialistRubricContract {
  readonly kind: 'generic' | 'test-pilot';
  readonly schemaName: 'specialist_findings_v1' | 'test_pilot_findings_v1';
  readonly envelope: z.ZodType<SpecialistFindingsEnvelope, unknown>;
  readonly rejectUnknownOutputKeys: boolean;
  readonly rejectUnknownFindingKeys: (rawFinding: unknown) => boolean;
  readonly buildMessages: (
    encodedContext: string,
    manifest: AgentManifestV1,
    headSha: string,
  ) => ReadonlyArray<{ readonly role: 'system' | 'user'; readonly content: string }>;
  readonly parseFinding: (
    value: unknown,
  ) => { success: true; data: Finding | TestPilotFinding } | { success: false };
}

const genericContract: SpecialistRubricContract = Object.freeze<SpecialistRubricContract>({
  kind: 'generic',
  schemaName: 'specialist_findings_v1',
  envelope: GenericFindingsEnvelopeSchema as z.ZodType<SpecialistFindingsEnvelope, unknown>,
  rejectUnknownOutputKeys: false,
  rejectUnknownFindingKeys: () => true,
  buildMessages: (encodedContext, manifest, headSha) =>
    Object.freeze([
      ...buildSharedSpecialistPrefix(encodedContext).map((message) => Object.freeze(message)),
      Object.freeze({
        role: 'user' as const,
        content: `Agent:${manifest.key};Head:${headSha};Scope:${manifest.scope}`,
      }),
    ]),
  parseFinding: (value) => {
    const parsed = FindingSchema.safeParse(value);
    return parsed.success
      ? { success: true as const, data: parsed.data }
      : { success: false as const };
  },
});

const testPilotContract: SpecialistRubricContract = Object.freeze<SpecialistRubricContract>({
  kind: 'test-pilot',
  schemaName: 'test_pilot_findings_v1',
  envelope: TestPilotFindingsEnvelopeSchema as z.ZodType<SpecialistFindingsEnvelope, unknown>,
  rejectUnknownOutputKeys: true,
  rejectUnknownFindingKeys: (rawFinding) =>
    typeof rawFinding === 'object' &&
    rawFinding !== null &&
    !Array.isArray(rawFinding) &&
    hasOnlyKeys(rawFinding, TEST_PILOT_FINDING_KEYS),
  buildMessages: (encodedContext) =>
    Object.freeze(testPilotPrompt(encodedContext).map((message) => Object.freeze(message))),
  parseFinding: (value) => {
    const parsed = TestPilotFindingSchema.safeParse(value);
    return parsed.success
      ? { success: true as const, data: parsed.data }
      : { success: false as const };
  },
});

/**
 * Resolve the prompt, declarative envelope, and strict finding parser for a
 * specialist stage. Returns null when an explicit rubric binding does not
 * match the validated manifest key and rubric reference.
 */
export function resolveSpecialistRubricContract(
  manifest: AgentManifestV1,
  rubric: unknown,
): SpecialistRubricContract | null {
  if (rubric === undefined) return genericContract;
  if (typeof rubric !== 'object' || rubric === null || Array.isArray(rubric)) return null;
  if (!hasOnlyKeys(rubric, RUBRIC_KEYS)) return null;
  const { key, rubricRef } = rubric as { key?: unknown; rubricRef?: unknown };
  if (key !== 'test-pilot' || manifest.key !== 'test-pilot') return null;
  if (typeof rubricRef !== 'object' || rubricRef === null || Array.isArray(rubricRef)) return null;
  if (!hasOnlyKeys(rubricRef, RUBRIC_REF_KEYS)) return null;
  const ref = rubricRef as { key?: unknown; version?: unknown };
  if (ref.key !== manifest.rubricRef.key || ref.version !== manifest.rubricRef.version) return null;
  return testPilotContract;
}
