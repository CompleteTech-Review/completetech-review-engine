import { assessDataStewardCi } from './data-steward-ci.js';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const identity = z.string().trim().min(1).max(512);
const resultSchema = z.strictObject({
  testUniqueId: identity,
  testName: identity,
  status: z.enum(['failed', 'passed', 'error', 'skipped', 'unknown']),
  evidenceRef: identity,
  attribution: z
    .strictObject({
      findingId: identity,
      testUniqueId: identity,
      modelUniqueId: identity,
    })
    .nullable(),
});
const nodeSchema = z.strictObject({
  uniqueId: identity,
  resourceType: z.enum(['test', 'model', 'source', 'seed', 'snapshot', 'other']),
  dependsOn: z.array(identity).max(1000),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: identity,
    headSha: sha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  manifest: z.strictObject({ complete: z.boolean(), nodes: z.array(nodeSchema).max(10000) }),
});

type Result = z.infer<typeof resultSchema>;
type Node = z.infer<typeof nodeSchema>;

function sameScope(left: z.infer<typeof scopeSchema>, right: z.infer<typeof scopeSchema>) {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

/**
 * Bind trusted normalized dbt test results to the exact model dependency in a
 * supplied manifest inventory before passing reproduced evidence to DataSteward.
 * The caller remains responsible for source trust, execution, freshness and the
 * independent test/model attribution. This helper is deliberately internal.
 */
export function assessDataStewardDbtResultLineage(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  let review: z.infer<typeof scopeSchema>;
  try {
    parsed = inputSchema.parse(input);
    review = scopeSchema.parse(reviewScope);
  } catch {
    throw new Error('Invalid DataSteward dbt result summary');
  }
  if (!sameScope(parsed.scope, review) || parsed.finding.headSha !== parsed.scope.headSha) {
    throw new Error('DataSteward dbt result scope mismatch');
  }

  const byId = new Map<string, Node>();
  for (const node of parsed.manifest.nodes) {
    if (byId.has(node.uniqueId)) throw new Error('Duplicate dbt manifest node');
    byId.set(node.uniqueId, node);
  }
  const seen = new Map<string, Result>();
  for (const result of parsed.results) {
    const prior = seen.get(result.testUniqueId);
    if (prior && JSON.stringify(prior) !== JSON.stringify(result)) {
      throw new Error('Conflicting dbt test results');
    }
    seen.set(result.testUniqueId, result);
  }

  const evidence = [...seen.values()].map((result, index) => {
    const testNode = byId.get(result.testUniqueId);
    const modelDependencies =
      testNode?.resourceType === 'test'
        ? [...new Set(testNode.dependsOn.filter((id) => byId.get(id)?.resourceType === 'model'))]
        : [];
    const attribution = result.attribution;
    const independentMatch =
      attribution?.findingId === parsed.finding.id &&
      attribution.testUniqueId === result.testUniqueId &&
      modelDependencies.length === 1 &&
      attribution.modelUniqueId === modelDependencies[0];
    const reproduced = parsed.manifest.complete && independentMatch && result.status === 'failed';
    const disposition =
      !parsed.manifest.complete || !testNode || modelDependencies.length === 0
        ? 'lineage-unavailable'
        : modelDependencies.length > 1
          ? 'ambiguous-dependency'
          : !independentMatch
            ? 'unrelated-result'
            : result.status === 'failed'
              ? 'reproduced'
              : result.status === 'passed'
                ? 'passed'
                : 'inconclusive';
    return {
      ...parsed.scope,
      findingId: reproduced ? parsed.finding.id : `dbt-unmatched-${index}`,
      tool: 'dbt-tests' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome: reproduced
        ? ('reproduced' as const)
        : result.status === 'passed' && independentMatch
          ? ('passed' as const)
          : ('inconclusive' as const),
      evidenceRef: result.evidenceRef,
      testUniqueId: result.testUniqueId,
      testName: result.testName,
      modelUniqueId: independentMatch ? attribution!.modelUniqueId : null,
      disposition,
    };
  });

  const assessment = assessDataStewardCi(
    {
      scope: parsed.scope,
      finding: parsed.finding,
      complete: parsed.complete && parsed.manifest.complete,
      evidence: evidence.map(
        ({
          testUniqueId: _test,
          testName: _name,
          modelUniqueId: _model,
          disposition: _disposition,
          ...item
        }) => item,
      ),
    },
    review,
  );
  const matched = evidence.filter((item) => item.disposition === 'reproduced');
  const missingLineage = evidence.some((item) => item.disposition === 'lineage-unavailable');
  const ambiguous = evidence.some((item) => item.disposition === 'ambiguous-dependency');
  const unrelated = evidence.some((item) => item.disposition === 'unrelated-result');
  const message = matched.length
    ? 'A failed dbt test is independently associated with this finding and confirmed by the manifest dependency.'
    : evidence.length === 0
      ? parsed.complete && parsed.manifest.complete
        ? 'No dbt CI evidence is available for this review.'
        : 'dbt CI evidence availability is unknown because the result or manifest inventory is incomplete.'
      : missingLineage
        ? 'dbt results are available, but required manifest lineage is missing or the manifest inventory is incomplete.'
        : ambiguous
          ? 'dbt results are available, but a test has ambiguous model dependencies.'
          : unrelated
            ? 'dbt results are available, but no independently associated test and model pair reproduces this finding.'
            : 'dbt results are available, but the associated test passed or was inconclusive.';
  return {
    ...assessment,
    evidenceLevel: matched.length ? assessment.evidenceLevel : parsed.finding.evidenceLevel,
    evidenceRefs: matched.map((item) => item.evidenceRef).sort(),
    card: message,
    summary: message,
    results: evidence.map(({ testUniqueId, testName, modelUniqueId, disposition }) => ({
      testUniqueId,
      testName,
      modelUniqueId,
      disposition,
    })),
  };
}
