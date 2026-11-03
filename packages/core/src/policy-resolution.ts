import { z } from 'zod';

/**
 * The six policy scopes in resolution order. Every later scope may only tighten the
 * effective policy; a value that relaxes a mandatory review, data-security, budget or
 * provider constraint is rejected rather than silently ignored.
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
  minimumEvidenceLevel: z.enum([
    'model_inferred',
    'static_tool',
    'test_reproduced',
    'runtime_verified',
  ]),
  minimumSeverity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
  minimumConfidence: z.number().min(0).max(1),
  maxInlineComments: z.number().int().min(0).max(100),
  requireVerifier: z.boolean(),
  requireDataIsolation: z.boolean(),
  mandatoryAgents: z.array(z.string().min(1)),
  /** null means every provider is allowed; a list is a restriction. */
  allowedProviders: z.array(z.string().min(1)).nullable(),
  /** null means no platform budget cap; a number is a cap in review units. */
  maxReviewUnits: z.number().positive().nullable(),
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
  minimumEvidenceLevel: 'static_tool',
  minimumSeverity: 'high',
  minimumConfidence: 0.7,
  maxInlineComments: 10,
  requireVerifier: false,
  requireDataIsolation: false,
  mandatoryAgents: [],
  allowedProviders: null,
  maxReviewUnits: null,
});

export class PolicyTighteningError extends Error {
  constructor(
    readonly field: keyof PolicyDocument,
    readonly scope: PolicyScope,
    readonly previous: unknown,
    readonly attempted: unknown,
  ) {
    super(`policy scope ${scope} cannot relax ${field}`);
    this.name = 'PolicyTighteningError';
  }
}

const EVIDENCE_RANK = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
} as const;
const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, blocker: 4 } as const;

function assertTightens(
  field: keyof PolicyDocument,
  current: unknown,
  next: unknown,
  scope: PolicyScope,
): void {
  if (field === 'minimumEvidenceLevel') {
    if (
      EVIDENCE_RANK[next as keyof typeof EVIDENCE_RANK] <
      EVIDENCE_RANK[current as keyof typeof EVIDENCE_RANK]
    ) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'minimumSeverity') {
    if (
      SEVERITY_RANK[next as keyof typeof SEVERITY_RANK] <
      SEVERITY_RANK[current as keyof typeof SEVERITY_RANK]
    ) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'minimumConfidence') {
    if ((next as number) < (current as number)) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'maxInlineComments') {
    if ((next as number) > (current as number)) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'requireVerifier' || field === 'requireDataIsolation') {
    if (current === true && next === false) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'mandatoryAgents') {
    const currentAgents = current as readonly string[];
    const nextAgents = next as readonly string[];
    if (!currentAgents.every((agent) => nextAgents.includes(agent))) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
    return;
  }
  if (field === 'allowedProviders') {
    if (current !== null) {
      if (next === null) {
        throw new PolicyTighteningError(field, scope, current, next);
      }
      const currentProviders = current as readonly string[];
      const nextProviders = next as readonly string[];
      if (!nextProviders.every((provider) => currentProviders.includes(provider))) {
        throw new PolicyTighteningError(field, scope, current, next);
      }
    }
    return;
  }
  if (field === 'maxReviewUnits') {
    if (next === null) {
      if (current !== null) {
        throw new PolicyTighteningError(field, scope, current, next);
      }
      return;
    }
    if (current !== null && (next as number) > (current as number)) {
      throw new PolicyTighteningError(field, scope, current, next);
    }
  }
}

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
 * rejected. The built-in default is the floor, and every layer may only tighten it.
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
      if (value === undefined) {
        continue;
      }
      assertTightens(field, values[field], value, layer.scope);
      (values as Record<string, unknown>)[field] = Array.isArray(value) ? [...value] : value;
      provenance[field] = layer.scope;
    }
  }

  return {
    values: PolicyDocumentSchema.parse(values),
    provenance,
    layers: ordered.map((layer) => ({ scope: layer.scope, version: layer.version })),
  };
}
