import { z } from 'zod';
import { admitInfraCiSummary } from './infra-ci-summary-admission.js';

const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: identifier,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const toolSchema = z.enum([
  'terraform-validate',
  'terraform-plan',
  'opentofu-validate',
  'opentofu-plan',
]);
const statusSchema = z.enum(['valid', 'invalid', 'no_changes', 'changes', 'error', 'inconclusive']);
const expectedSchema = scopeSchema.extend({
  executionId: identifier,
  tool: toolSchema,
  workspace: identifier,
});
const resultSchema = expectedSchema.extend({
  status: statusSchema,
  changedResources: z.number().int().min(0).max(100_000).optional(),
});
const reproductionSchema = scopeSchema.extend({
  executionId: identifier,
  findingId: identifier,
  workspace: identifier,
  verified: z.literal(true),
  method: z.literal('test'),
});
const associationSchema = scopeSchema.extend({
  executionId: identifier,
  findingId: identifier,
  workspace: identifier,
  trusted: z.boolean(),
  reproduction: reproductionSchema.optional(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: identifier,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  expected: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('absent') }),
    z.strictObject({ state: z.literal('present'), executions: z.array(expectedSchema).max(1000) }),
  ]),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

type Scope = z.infer<typeof scopeSchema>;

function sameScope(left: Scope, right: Scope) {
  return (
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function phase(tool: z.infer<typeof toolSchema>) {
  return tool.endsWith('-validate') ? 'validate' : 'plan';
}

function identity(item: { tool: string; workspace: string }) {
  return `${item.tool}\u0000${item.workspace}`;
}

/** Pair separately expected CI executions with bounded normalized summaries before admission. */
export function pairInfraCiExecutions(input: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    throw new Error('Invalid Infra CI execution pairing');
  }

  const { scope, finding, expected, results, associations } = parsed;
  if (finding.headSha !== scope.headSha) throw new Error('Invalid Infra CI execution pairing');

  const expectedById = new Map<string, z.infer<typeof expectedSchema>>();
  const expectedIdentities = new Set<string>();
  if (expected.state === 'present') {
    for (const item of expected.executions) {
      if (
        !sameScope(scope, item) ||
        expectedById.has(item.executionId) ||
        expectedIdentities.has(identity(item))
      ) {
        throw new Error('Invalid Infra CI execution pairing');
      }
      expectedById.set(item.executionId, item);
      expectedIdentities.add(identity(item));
    }
  }

  const resultsById = new Map<string, (typeof results)[number]>();
  const resultIdentities = new Set<string>();
  for (const item of results) {
    const planned = expectedById.get(item.executionId);
    if (
      !planned ||
      !sameScope(scope, item) ||
      planned.tool !== item.tool ||
      planned.workspace !== item.workspace ||
      resultsById.has(item.executionId) ||
      resultIdentities.has(identity(item)) ||
      (phase(item.tool) === 'validate' && ['no_changes', 'changes'].includes(item.status)) ||
      (phase(item.tool) === 'plan' && ['valid', 'invalid'].includes(item.status))
    ) {
      throw new Error('Invalid Infra CI execution pairing');
    }
    resultsById.set(item.executionId, item);
    resultIdentities.add(identity(item));
  }

  const associationIdentities = new Set<string>();
  for (const association of associations) {
    if (!sameScope(scope, association)) throw new Error('Invalid Infra CI execution pairing');
    if (association.reproduction && !sameScope(scope, association.reproduction)) {
      throw new Error('Invalid Infra CI execution pairing');
    }
    const result = resultsById.get(association.executionId);
    const associationIdentity = `${association.executionId}\u0000${association.findingId}\u0000${association.workspace}`;
    if (associationIdentities.has(associationIdentity)) {
      throw new Error('Invalid Infra CI execution pairing');
    }
    associationIdentities.add(associationIdentity);
    if (result && association.workspace !== result.workspace) {
      throw new Error('Invalid Infra CI execution pairing');
    }
    if (
      result &&
      association.reproduction &&
      (association.reproduction.executionId !== result.executionId ||
        association.reproduction.workspace !== result.workspace)
    ) {
      throw new Error('Invalid Infra CI execution pairing');
    }
  }
  const matchedAssociations = associations.filter((association) =>
    resultsById.has(association.executionId),
  );
  const complete =
    expected.state === 'present' &&
    resultsById.size === expected.executions.length &&
    expected.executions.every((item) => resultsById.has(item.executionId));

  return admitInfraCiSummary({
    scope,
    finding,
    complete,
    results: [...resultsById.values()]
      .sort((left, right) => left.executionId.localeCompare(right.executionId))
      .map(({ workspace: _workspace, ...result }) => result),
    associations: matchedAssociations
      .sort(
        (left, right) =>
          left.executionId.localeCompare(right.executionId) ||
          left.findingId.localeCompare(right.findingId) ||
          left.workspace.localeCompare(right.workspace),
      )
      .map(({ workspace: _workspace, reproduction, ...association }) => ({
        ...association,
        ...(reproduction
          ? (({ workspace: _reproductionWorkspace, ...rest }) => ({ reproduction: rest }))(
              reproduction,
            )
          : {}),
      })),
  });
}
