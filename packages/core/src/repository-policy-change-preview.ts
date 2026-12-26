import {
  PolicyTighteningError,
  type PolicyLayer,
  type PolicyDocument,
} from './policy-resolution.js';
import { resolveRepositoryPolicy } from './repository-policy.js';

export type RepositoryPolicyChangePreview =
  | { allowed: true; addedAgents: string[]; removedAgents: string[] }
  | { allowed: false; field: keyof PolicyDocument };

/** Pure preview only. The caller must supply complete, trusted inherited layers and revalidate on write. */
export function previewRepositoryPolicyChange(
  current: unknown,
  proposed: unknown,
  sourceVersion: string,
  inheritedLayers: readonly PolicyLayer[],
): RepositoryPolicyChangePreview {
  if (
    inheritedLayers.some((layer) => layer.scope !== 'platform' && layer.scope !== 'organization')
  ) {
    throw new Error('Expected only platform and organization policy layers');
  }
  const before = resolveRepositoryPolicy(current, sourceVersion, inheritedLayers).policy;
  try {
    const after = resolveRepositoryPolicy(proposed, sourceVersion, inheritedLayers).policy;
    const oldAgents = new Set(before.values.mandatoryAgents);
    const newAgents = new Set(after.values.mandatoryAgents);
    return {
      allowed: true,
      addedAgents: [...newAgents].filter((agent) => !oldAgents.has(agent)).sort(),
      removedAgents: [...oldAgents].filter((agent) => !newAgents.has(agent)).sort(),
    };
  } catch (error) {
    if (error instanceof PolicyTighteningError && error.scope === 'repository') {
      return { allowed: false, field: error.field };
    }
    throw error;
  }
}
