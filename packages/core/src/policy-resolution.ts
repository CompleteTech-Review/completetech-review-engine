import { z } from 'zod';

/**
 * The six policy scopes in resolution order. A later scope may override an earlier
 * one; the resolved value records which scope supplied each field.
 */
export const POLICY_SCOPE_ORDER = [
  'platform',
  'organization',
  'repository',
  'workflow',
  'agent',
  'request',
] as const;

export const PolicyScopeSchema = z.enum(POLICY_SCOPE_ORDER);
export type PolicyScope = z.infer<typeof PolicyScopeSchema>;

const POLICY_FIELDS = {
  minimumEvidenceLevel: z.enum(['tool_verified', 'runtime_verified', 'model_inferred']),
  minimumSeverity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  minimumConfidence: z.number().min(0).max(1),
  maxInlineComments: z.number().int().min(0).max(100),
  requireVerifier: z.boolean(),
} as const;

export const PolicyDocumentSchema = z.object(POLICY_FIELDS);
export type PolicyDocument = z.infer<typeof PolicyDocumentSchema>;

export const PolicyLayerSchema = z.object({
  scope: PolicyScopeSchema,
  version: z.string().min(1),
  values: z.object(POLICY_FIELDS).partial(),
});
export type PolicyLayer = z.infer<typeof PolicyLayerSchema>;

export const DEFAULT_POLICY: PolicyDocument = Object.freeze({
  minimumEvidenceLevel: 'tool_verified',
  minimumSeverity: 'high',
  minimumConfidence: 0.7,
  maxInlineComments: 10,
  requireVerifier: false,
});

export interface PolicyLayerSummary {
  readonly scope: PolicyScope;
  readonly version: string;
}

export interface ResolvedPolicy {
  readonly values: PolicyDocument;
  readonly provenance: Readonly<Record<keyof PolicyDocument, PolicyScope | 'default'>>;
  readonly layers: readonly PolicyLayerSummary[];
}

/**
 * Resolve the platform floor, organization, repository, workflow, agent and request
 * layers in that fixed order. The input may arrive in any order; duplicate scopes are
 * rejected because two policies at one scope have no defined precedence.
 */
export function resolvePolicy(layers: readonly PolicyLayer[]): ResolvedPolicy {
  const parsed = layers.map((layer) => PolicyLayerSchema.parse(layer));
  const byScope = new Map<PolicyScope, PolicyLayer>();
  for (const layer of parsed) {
    if (byScope.has(layer.scope)) {
      throw new Error(`duplicate policy scope: ${layer.scope}`);
    }
    byScope.set(layer.scope, layer);
  }

  const ordered = POLICY_SCOPE_ORDER.flatMap((scope) => {
    const layer = byScope.get(scope);
    return layer === undefined ? [] : [layer];
  });

  const values: PolicyDocument = { ...DEFAULT_POLICY };
  const provenance = Object.fromEntries(
    Object.keys(POLICY_FIELDS).map((field) => [field, 'default']),
  ) as Record<keyof PolicyDocument, PolicyScope | 'default'>;

  for (const layer of ordered) {
    for (const field of Object.keys(POLICY_FIELDS) as Array<keyof PolicyDocument>) {
      const value = layer.values[field];
      if (value !== undefined) {
        (values as Record<string, unknown>)[field] = value;
        provenance[field] = layer.scope;
      }
    }
  }

  return {
    values: PolicyDocumentSchema.parse(values),
    provenance,
    layers: ordered.map((layer) => ({ scope: layer.scope, version: layer.version })),
  };
}
