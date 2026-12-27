import { isBranchReference } from './branch-reference.js';

/** The caller supplies an admitted repository and exact base branch, not the review head. */
export type BaseBranchBinding = Readonly<{ repositoryId: number; baseBranch: string }>;

/**
 * Trusted read-only adapter. It must request rules applicable to this exact repository and branch,
 * establish permission and report complete only after all pages have been obtained successfully.
 * Response metadata is deliberately checked independently of the rule payload.
 */
export type RulesetsTransport = Readonly<{
  read(binding: BaseBranchBinding): Promise<unknown>;
}>;

export type BaseBranchRequirement = Readonly<{
  context: string;
  integrationId: number | null;
  rulesetId: number;
  rulesetSourceType: string;
  rulesetSource: string;
}>;
export type BaseBranchRules = Readonly<
  BaseBranchBinding & { requirements: readonly BaseBranchRequirement[] }
>;

export class BaseBranchRulesError extends Error {
  constructor(readonly reason: 'invalid_input' | 'unavailable' | 'invalid_response') {
    super(`Base branch rules ${reason}`);
    this.name = 'BaseBranchRulesError';
  }
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BaseBranchRulesError('invalid_response');
  return value as Record<string, unknown>;
};
const positiveId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !/[\p{Cc}]/u.test(value);

export async function readBaseBranchRules(
  input: BaseBranchBinding,
  transport: RulesetsTransport,
): Promise<BaseBranchRules> {
  if (!input || !positiveId(input.repositoryId) || !isBranchReference(input.baseBranch))
    throw new BaseBranchRulesError('invalid_input');
  const binding = Object.freeze({ repositoryId: input.repositoryId, baseBranch: input.baseBranch });
  let raw: unknown;
  try {
    raw = await transport.read(binding);
  } catch {
    throw new BaseBranchRulesError('unavailable');
  }
  const response = object(raw);
  if (
    response.repositoryId !== binding.repositoryId ||
    response.baseBranch !== binding.baseBranch ||
    response.permission !== 'read' ||
    response.complete !== true ||
    !Array.isArray(response.rules)
  )
    throw new BaseBranchRulesError('invalid_response');
  const requirements: BaseBranchRequirement[] = [];
  for (const rawRule of response.rules) {
    const rule = object(rawRule);
    if (typeof rule.type !== 'string' || !/^[a-z][a-z0-9_]*$/u.test(rule.type))
      throw new BaseBranchRulesError('invalid_response');
    if (rule.type !== 'required_status_checks') continue;
    const parameters = object(rule.parameters);
    if (
      !positiveId(rule.ruleset_id) ||
      !nonempty(rule.ruleset_source_type) ||
      !nonempty(rule.ruleset_source) ||
      !Array.isArray(parameters.required_status_checks)
    )
      throw new BaseBranchRulesError('invalid_response');
    for (const rawCheck of parameters.required_status_checks) {
      const check = object(rawCheck);
      if (
        !nonempty(check.context) ||
        (check.integration_id !== undefined &&
          check.integration_id !== null &&
          !positiveId(check.integration_id))
      )
        throw new BaseBranchRulesError('invalid_response');
      requirements.push(
        Object.freeze({
          context: check.context,
          integrationId:
            check.integration_id === undefined || check.integration_id === null
              ? null
              : check.integration_id,
          rulesetId: rule.ruleset_id,
          rulesetSourceType: rule.ruleset_source_type,
          rulesetSource: rule.ruleset_source,
        }),
      );
    }
  }
  return Object.freeze({ ...binding, requirements: Object.freeze(requirements) });
}
