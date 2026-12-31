import {
  resolvePolicy,
  resolveRepositoryPolicy,
  resolveRepositoryPolicyOverride,
  type PolicyDocument,
  type PolicyLayer,
  type RepositoryPolicy,
} from '@ctr/core';

export interface PolicyPreviewInput {
  inherited: readonly PolicyLayer[];
  file: unknown;
  baseVersion: string;
  override: Pick<RepositoryPolicy, 'agents' | 'thresholds'>;
  overrideVersion: string;
}

const labels = {
  mandatoryAgents: 'Agents',
  minimumEvidenceLevel: 'Minimum evidence level',
  minimumSeverity: 'Minimum severity',
  minimumConfidence: 'Minimum confidence',
  maxInlineComments: 'Maximum inline comments',
  requireVerifier: 'Verifier required',
  requireDataIsolation: 'Data isolation required',
  maxReviewUnits: 'Budget',
  allowedProviders: 'Allowed providers',
} satisfies Record<keyof PolicyDocument, string>;

function resolveInputs({
  inherited,
  file,
  baseVersion,
  override,
  overrideVersion,
}: PolicyPreviewInput) {
  try {
    return {
      limits: resolvePolicy(inherited).values,
      base: resolveRepositoryPolicy(file, baseVersion, inherited),
      result: resolveRepositoryPolicyOverride(
        file,
        baseVersion,
        inherited,
        override,
        overrideVersion,
      ),
    };
  } catch {
    // A malformed example invalidates the comparison. Never expose parser diagnostics.
    return null;
  }
}

export function resolvePolicyPreview(input: PolicyPreviewInput) {
  const resolved = resolveInputs(input);
  if (!resolved) return null;
  const { limits, base, result } = resolved;
  const { configuration, policy } = base;
  const { override } = input;

  const fields = Object.keys(labels) as (keyof PolicyDocument)[];
  const rows = fields.map((field) => {
    const file =
      field === 'mandatoryAgents' ? configuration.agents : configuration.thresholds?.[field];
    const attempted = field === 'mandatoryAgents' ? override.agents : override.thresholds?.[field];
    const effective = result.values[field];
    const row = {
      field,
      label: labels[field],
      inherited: limits[field],
      file,
      attempted,
      effective,
    };
    const scope = policy.provenance[field];
    const source =
      scope === 'repository' ? 'Base file' : scope.charAt(0).toUpperCase() + scope.slice(1);

    // Only the composer decides which proposals were rejected. Equal values are valid.
    const conflict = result.conflicts.find((item) => item.field === field);
    if (conflict) {
      return {
        ...row,
        source,
        attempted: conflict.serverValue,
        effective: conflict.effectiveValue,
        resolution: `Rejected. Retained the stricter ${source.toLowerCase()} constraint.`,
      };
    }
    if (attempted === undefined) return { ...row, source, resolution: 'No override proposed.' };
    if (field === 'mandatoryAgents') {
      const existing = policy.values.mandatoryAgents;
      const added = result.values.mandatoryAgents.some((agent) => !existing.includes(agent));
      if (!added)
        return {
          ...row,
          source,
          resolution: 'Accepted. All proposed agents are already mandatory.',
        };
      return {
        ...row,
        source: existing.length ? `${source} + Server` : 'Server',
        resolution: 'Accepted. Server additions preserve all mandatory agents.',
      };
    }
    const previous = policy.values[field];
    const matches =
      Array.isArray(previous) && Array.isArray(effective)
        ? previous.length === effective.length &&
          previous.every((value, i) => value === effective[i])
        : previous === effective;
    return {
      ...row,
      source: 'Server',
      resolution: matches ? 'Accepted. Matches the base value.' : 'Accepted.',
    };
  });

  return { baseVersion: result.baseVersion, overrideVersion: result.overrideVersion, rows };
}
