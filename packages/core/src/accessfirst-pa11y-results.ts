import { z } from 'zod';
import {
  evaluateAccessFirstCi,
  type AccessFirstCiFinding,
  type AccessFirstCiScope,
} from './access-first-ci.js';

const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
const provenanceSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    runnerRevision: identity,
    executedPages: z.array(identity).max(2000),
  })
  .strict();
const findingSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    page: identity,
    rule: identity,
    target: identity,
    findingType: z.enum(['keyboard', 'focus', 'contrast', 'semantics', 'aria']),
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
    evidence: z
      .object({
        source: z.enum(['model', 'static_tool', 'test']),
        tier: z.union([z.literal(0), z.literal(1)]),
      })
      .strict(),
  })
  .strict();
const mappingSchema = z
  .object({ runnerRevision: identity, code: identity, rule: identity })
  .strict();
const resultSchema = z
  .object({
    page: identity,
    code: identity,
    target: identity,
    outcome: z.enum(['failed', 'passed']),
    kind: z.enum(['error', 'warning', 'notice']),
    complete: z.boolean(),
  })
  .strict();

export type AccessFirstPa11yProvenance = z.infer<typeof provenanceSchema>;
export type AccessFirstPa11yRuleMapping = z.infer<typeof mappingSchema>;
export type AccessFirstPa11yResult = z.infer<typeof resultSchema>;
export type AccessFirstPa11yFinding = AccessFirstCiFinding & { page: string };

/**
 * Converts normalized Pa11y results into core CI evidence. Provenance is supplied
 * separately from report data and must come from the trusted execution boundary.
 */
export function evaluateAccessFirstPa11yResults(
  scopeInput: AccessFirstCiScope,
  findingInput: AccessFirstPa11yFinding,
  provenanceInput: AccessFirstPa11yProvenance,
  mappingsInput: readonly AccessFirstPa11yRuleMapping[],
  resultsInput: readonly AccessFirstPa11yResult[],
) {
  const scope = scopeInput;
  const finding = findingSchema.parse(findingInput);
  const provenance = provenanceSchema.parse(provenanceInput);
  const mappings = z.array(mappingSchema).max(2000).parse(mappingsInput);
  const results = z.array(resultSchema).max(2000).parse(resultsInput);
  if (
    provenance.installationId !== scope.installationId ||
    provenance.repositoryId !== scope.repositoryId ||
    provenance.headSha !== scope.headSha ||
    finding.installationId !== scope.installationId ||
    finding.repositoryId !== scope.repositoryId ||
    finding.headSha !== scope.headSha
  ) {
    throw new TypeError('AccessFirst Pa11y scope mismatch');
  }

  const executedPages = new Set(provenance.executedPages);
  const trustedMappings = mappings.filter(
    (mapping) => mapping.runnerRevision === provenance.runnerRevision,
  );
  const observations = results.flatMap((result) => {
    if (
      !executedPages.has(result.page) ||
      result.page !== finding.page ||
      result.kind !== 'error' ||
      result.outcome !== 'failed' ||
      !result.complete
    ) {
      return [];
    }
    const mappedRules = new Set(
      trustedMappings
        .filter((mapping) => mapping.code === result.code)
        .map((mapping) => mapping.rule),
    );
    if (mappedRules.size !== 1 || !mappedRules.has(finding.rule)) return [];
    return [
      {
        ...scope,
        tool: 'pa11y' as const,
        tier: 1 as const,
        rule: finding.rule,
        target: result.target,
        outcome: 'failed' as const,
        source: 'test' as const,
      },
    ];
  });
  const { page: _page, ...ciFinding } = finding;
  return evaluateAccessFirstCi(scope, ciFinding, observations);
}
