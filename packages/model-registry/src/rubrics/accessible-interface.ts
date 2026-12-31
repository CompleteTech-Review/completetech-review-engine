import { z } from 'zod';
import { AccessFirstFindingSchema, FindingSchema } from '@ctr/core';

const sharedFields = {
  id: z.string(),
  fingerprint: z.string(),
  agentId: z.string(),
  title: z.string(),
  body: z.string(),
  severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  confidence: z.number(),
  file: z.string(),
  line: z.number().optional(),
  status: z.string(),
  headSha: z.string(),
};
const accessFirstFields = {
  agentId: z.literal('access-first'),
  evidenceLevel: z.literal('model_inferred'),
  status: z.literal('open'),
  findingType: z.enum(['semantics', 'aria', 'keyboard', 'focus', 'contrast']),
  evidence: z.object({ source: z.literal('model'), tier: z.literal(0) }),
  wcag: z.array(z.string()),
  remediation: z.string(),
};
const visualGuardFields = {
  agentId: z.literal('visual-guard'),
  evidenceLevel: z.literal('model_inferred'),
  status: z.literal('open'),
  findingType: z.enum(['visual-inconsistency', 'layout-defect', 'design-token-violation']),
  recommendation: z.string(),
};
const journeyWiseFields = {
  agentId: z.literal('journey-wise'),
  evidenceLevel: z.literal('model_inferred'),
  status: z.literal('open'),
  findingType: z.enum(['workflow-friction', 'missing-feedback', 'confusing-workflow']),
  recommendation: z.string(),
};
const localeGuardFields = {
  agentId: z.literal('locale-guard'),
  evidenceLevel: z.literal('model_inferred'),
  status: z.literal('open'),
  findingType: z.enum([
    'missing-translation',
    'broken-interpolation',
    'locale-handling-issue',
    'locale-format-issue',
    'unicode-text-issue',
    'rtl-layout-issue',
  ]),
  recommendation: z.string(),
};

const VisualGuardFindingSchema = FindingSchema.extend({
  ...visualGuardFields,
}).strict();
const JourneyWiseFindingSchema = FindingSchema.extend({
  ...journeyWiseFields,
}).strict();
const LocaleGuardFindingSchema = FindingSchema.extend({
  ...localeGuardFields,
}).strict();

function makeContract<const T extends z.ZodRawShape>(
  rubricRef: { key: string; version: string },
  fields: T,
  domainSchema: z.ZodType,
  instructions: string,
) {
  const wireSchema = z.strictObject({
    ...sharedFields,
    status: z.literal('open'),
    ...fields,
  });
  return Object.freeze({
    rubricRef: Object.freeze(rubricRef),
    fields: Object.freeze(fields),
    suffix(context: string) {
      if (!context.startsWith('ctr-shared-pr-context-v1\n')) throw new TypeError('invalid context');
      return `${context}${instructions}`;
    },
    parse(findings: unknown) {
      const wireRows = z.array(wireSchema).max(100).parse(findings);
      const projectedKeys = [...new Set([...Object.keys(sharedFields), ...Object.keys(fields)])];
      return wireRows.map((row) => {
        const projected = Object.fromEntries(
          projectedKeys.map((key) => [key, row[key as keyof typeof row]]),
        );
        return domainSchema.parse(projected);
      });
    },
  });
}

/** Internal wire adapters for the four accessible-interface specialists. */
export const accessibleInterfaceContracts = Object.freeze({
  'access-first': makeContract(
    { key: 'access-first-review-rubric', version: '0.1.0' },
    accessFirstFields,
    AccessFirstFindingSchema,
    '\n\nAccessFirst rubric v0.1.0: review HTML semantics, ARIA, keyboard navigation, focus management, and contrast. Use findingType semantics, aria, keyboard, focus, or contrast. Include accurate WCAG success criterion references and concrete remediation. Model observations use model_inferred evidence only. Return open findings, never a verdict or decision.',
  ),
  'visual-guard': makeContract(
    { key: 'visual-guard-review-rubric', version: '0.1.0' },
    visualGuardFields,
    VisualGuardFindingSchema,
    '\n\nVisualGuard rubric v0.1.0: review components, styling, layouts, themes, typography, colors, and spacing. Use visual-inconsistency, layout-defect, or design-token-violation and give a concrete recommendation. Return open model_inferred findings, never a verdict or decision.',
  ),
  'journey-wise': makeContract(
    { key: 'journey-wise-review-rubric', version: '0.1.0' },
    journeyWiseFields,
    JourneyWiseFindingSchema,
    '\n\nJourneyWise rubric v0.1.0: review navigation, forms, onboarding, interaction flows, and loading, empty, and error states. Use workflow-friction, missing-feedback, or confusing-workflow and give a concrete recommendation. Return open model_inferred findings, never a verdict or decision.',
  ),
  'locale-guard': makeContract(
    { key: 'locale-guard-review-rubric', version: '0.1.0' },
    localeGuardFields,
    LocaleGuardFindingSchema,
    '\n\nLocaleGuard rubric v0.1.0: review translation resources, locale handling, formats, Unicode, and right-to-left layouts. Use the matching locale finding type and give a concrete recommendation. Return open model_inferred findings, never a verdict or decision.',
  ),
});

export type AccessibleInterfaceAgent = keyof typeof accessibleInterfaceContracts;
