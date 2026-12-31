import { z, type ZodRawShape } from 'zod';
import {
  buildPerfLensPrompt,
  buildPlatformScoutPrompt,
  buildScaleArchitectPrompt,
  PerfLensResponseSchema,
  PlatformScoutResponseSchema,
  ScaleArchitectResponseSchema,
} from '@ctr/review';

function extractSuffix(context: string, prompt: (context: string) => string): string {
  const rendered = prompt(context);
  if (!rendered.startsWith(context)) throw new TypeError('Prompt changed shared context bytes');
  return rendered.slice(context.length);
}

function contract(
  rubricRef: { readonly key: string; readonly version: string },
  prompt: (context: string) => string,
  response: { safeParse(value: unknown): { success: boolean; data?: { findings: unknown[] } } },
  fields: ZodRawShape,
) {
  return Object.freeze({
    rubricRef: Object.freeze(rubricRef),
    suffix: (context: string) => extractSuffix(context, prompt),
    fields: Object.freeze(fields),
    parse: (findings: unknown) => {
      const parsed = response.safeParse({ findings });
      if (!parsed.success) throw new TypeError('Invalid runtime capacity findings');
      return parsed.data!.findings;
    },
  });
}

/** Internal response extensions for the three runtime capacity specialists. */
export const runtimeCapacityContracts = Object.freeze({
  'perf-lens': contract(
    { key: 'perf-lens-review-rubric', version: '0.1.0' },
    buildPerfLensPrompt,
    PerfLensResponseSchema,
    {
      type: z.enum([
        'performance-regression',
        'bottleneck-analysis',
        'optimization-recommendation',
      ]),
      explanation: z.string(),
      recommendation: z.string(),
    },
  ),
  'scale-architect': contract(
    { key: 'scale-architect-review-rubric', version: '0.1.0' },
    buildScaleArchitectPrompt,
    ScaleArchitectResponseSchema,
    {
      type: z.enum(['capacity-bottleneck', 'consistency-risk', 'capacity-concern']),
      explanation: z.string(),
      recommendation: z.string(),
    },
  ),
  'platform-scout': contract(
    { key: 'platform-scout-review-rubric', version: '0.1.0' },
    buildPlatformScoutPrompt,
    PlatformScoutResponseSchema,
    {
      type: z.enum(['platform-incompatibility', 'unsupported-api', 'polyfill-recommendation']),
      environment: z.string(),
      explanation: z.string(),
      recommendation: z.string(),
    },
  ),
});
