import { z } from 'zod';
import { admitInfraCiSummary } from './infra-ci-summary-admission.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim());
const modulePath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value === '.' ||
      (!value.startsWith('/') &&
        value.split('/').every((part) => part && part !== '.' && part !== '..')),
  );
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
const bindingSchema = z.strictObject({
  ...scopeSchema.shape,
  executionId: identifier,
  tool: toolSchema,
  modulePath,
  workspace: identifier,
});
const resultSchema = bindingSchema.extend({
  status: z.enum(['valid', 'invalid', 'no_changes', 'changes', 'error', 'inconclusive']),
  changedResources: z.number().int().min(0).max(100_000).optional(),
});
const reproductionSchema = bindingSchema.extend({
  findingId: identifier,
  verified: z.literal(true),
  method: z.literal('test'),
});
const associationSchema = bindingSchema.extend({
  findingId: identifier,
  trusted: z.boolean(),
  reproduction: reproductionSchema.optional(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  target: z.strictObject({ modulePath, workspace: identifier }),
  finding: z.strictObject({ id: identifier, headSha: sha, evidenceLevel: z.string() }),
  complete: z.boolean(),
  executionInventory: z.array(bindingSchema).max(1000),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

function sameScope(left: z.infer<typeof scopeSchema>, right: z.infer<typeof scopeSchema>) {
  return (
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function sameBinding(left: z.infer<typeof bindingSchema>, right: z.infer<typeof bindingSchema>) {
  return (
    sameScope(left, right) &&
    left.executionId === right.executionId &&
    left.tool === right.tool &&
    left.modulePath === right.modulePath &&
    left.workspace === right.workspace
  );
}

/**
 * Binds normalized plan summaries and finding associations to independently
 * trusted execution inventory before passing the bounded projection onward.
 * The caller authenticates that inventory and establishes scope freshness.
 */
export function admitInfraModuleExecutionBinding(input: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  try {
    parsed = inputSchema.parse(input);
  } catch {
    throw new Error('Invalid Infra module execution binding');
  }

  const { scope, target, finding, complete, executionInventory, results, associations } = parsed;
  if (finding.headSha !== scope.headSha) throw new Error('Invalid Infra module execution binding');
  for (const record of [...executionInventory, ...results, ...associations]) {
    if (!sameScope(scope, record)) throw new Error('Invalid Infra module execution binding');
  }
  if (associations.some((item) => item.reproduction && !sameScope(scope, item.reproduction))) {
    throw new Error('Invalid Infra module execution binding');
  }

  const inventoryByExecution = new Map<string, z.infer<typeof bindingSchema>>();
  for (const item of executionInventory) {
    if (inventoryByExecution.has(item.executionId)) {
      throw new Error('Invalid Infra module execution binding');
    }
    inventoryByExecution.set(item.executionId, item);
  }

  const resultIds = new Set<string>();
  const boundResults = results.filter((item) => {
    if (resultIds.has(item.executionId)) throw new Error('Invalid Infra module execution binding');
    resultIds.add(item.executionId);
    const inventory = inventoryByExecution.get(item.executionId);
    if (!inventory) return false;
    if (!sameBinding(inventory, item)) throw new Error('Invalid Infra module execution binding');
    return item.modulePath === target.modulePath && item.workspace === target.workspace;
  });
  const boundResultIds = new Set(boundResults.map((item) => item.executionId));
  const boundAssociations = associations.flatMap((item) => {
    const inventory = inventoryByExecution.get(item.executionId);
    if (!inventory) return [];
    if (!sameBinding(inventory, item)) throw new Error('Invalid Infra module execution binding');
    if (item.reproduction && !sameBinding(inventory, item.reproduction)) {
      throw new Error('Invalid Infra module execution binding');
    }
    if (
      item.modulePath !== target.modulePath ||
      item.workspace !== target.workspace ||
      !boundResultIds.has(item.executionId)
    ) {
      return [];
    }
    const { modulePath: _modulePath, workspace: _workspace, tool: _tool, ...admissionItem } = item;
    const reproduction = item.reproduction
      ? {
          ...scope,
          executionId: item.reproduction.executionId,
          findingId: item.reproduction.findingId,
          verified: item.reproduction.verified,
          method: item.reproduction.method,
        }
      : undefined;
    return [{ ...admissionItem, ...(reproduction ? { reproduction } : {}) }];
  });

  const output = admitInfraCiSummary({
    scope,
    finding,
    complete,
    results: boundResults.map(
      ({ modulePath: _modulePath, workspace: _workspace, ...item }) => item,
    ),
    associations: boundAssociations,
  });
  if (boundResults.length > 0) {
    return {
      ...output,
      results: boundResults.map(
        ({ executionId, tool, modulePath, workspace, status, changedResources }) => ({
          executionId,
          tool,
          modulePath,
          workspace,
          status,
          ...(changedResources === undefined ? {} : { changedResources }),
        }),
      ),
    };
  }

  const missingMessage = `No CI evidence is available for module ${target.modulePath} in workspace ${target.workspace}.${complete ? '' : ' The snapshot is incomplete.'}`;
  return { ...output, card: missingMessage, summary: missingMessage, results: [] };
}
