import {
  PolicyTighteningError,
  resolvePolicy,
  type PolicyDocument,
  type PolicyLayer,
} from './policy-resolution.js';
import { RepositoryPolicySchema, resolveRepositoryPolicy } from './repository-policy.js';

// Only fields with defined tighten-only semantics are accepted.
const OverrideSchema = RepositoryPolicySchema.pick({ agents: true, thresholds: true });

export interface RepositoryPolicyOverrideConflict {
  field: keyof PolicyDocument;
  baseValue: PolicyDocument[keyof PolicyDocument];
  serverValue: PolicyDocument[keyof PolicyDocument];
  effectiveValue: PolicyDocument[keyof PolicyDocument];
}

/** Pure composition; the caller must authenticate, audit, persist and bind trusted revisions. */
export function resolveRepositoryPolicyOverride(
  file: unknown,
  baseVersion: string,
  inheritedLayers: readonly PolicyLayer[],
  override: unknown,
  overrideVersion: string,
) {
  if (
    typeof overrideVersion !== 'string' ||
    !overrideVersion.length ||
    overrideVersion.length > 256
  ) {
    throw new Error('Invalid server override version');
  }
  const parsed = OverrideSchema.parse(override);
  const base = resolveRepositoryPolicy(file, baseVersion, inheritedLayers);
  const baseline: PolicyLayer = {
    scope: 'platform',
    version: baseVersion,
    values: base.policy.values,
  };
  const accepted: PolicyLayer['values'] = {};
  const conflicts: RepositoryPolicyOverrideConflict[] = [];
  for (const [field, value] of Object.entries(parsed.thresholds ?? {})) {
    const key = field as keyof PolicyDocument;
    try {
      resolvePolicy([
        baseline,
        { scope: 'request', version: overrideVersion, values: { [key]: value } },
      ]);
      Object.assign(accepted, { [key]: value });
    } catch (error) {
      if (!(error instanceof PolicyTighteningError)) throw error;
      conflicts.push({
        field: key,
        baseValue: error.previous as PolicyDocument[typeof key],
        serverValue: error.attempted as PolicyDocument[typeof key],
        effectiveValue: error.previous as PolicyDocument[typeof key],
      });
    }
  }
  if (parsed.agents) {
    accepted.mandatoryAgents = [
      ...new Set([...base.policy.values.mandatoryAgents, ...parsed.agents]),
    ];
  }
  const effective = resolvePolicy([
    baseline,
    { scope: 'request', version: overrideVersion, values: accepted },
  ]);
  return { values: effective.values, conflicts, baseVersion, overrideVersion };
}
