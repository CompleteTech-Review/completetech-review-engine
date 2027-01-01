import { z } from 'zod';

const headSha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  repository: z.string().min(1).max(200).regex(/\S/),
  headSha,
});
const bindingSchema = z.strictObject({
  name: z.string().min(1).max(200).regex(/\S/),
  digest,
  findingId: z.string().min(1).max(200).regex(/\S/),
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  repository: z.string().min(1).max(200).regex(/\S/),
  headSha,
});
const observationSchema = z.strictObject({
  digest,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  repository: z.string().min(1).max(200).regex(/\S/),
  headSha,
  findingId: z.string().min(1).max(200).regex(/\S/),
  kind: z.enum(['cosign-verification', 'built-image-scan']),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'not_reproduced']),
});

export type SupplyArtifactScope = z.infer<typeof scopeSchema>;
export type SupplyArtifactBinding = z.infer<typeof bindingSchema>;
export type SupplyArtifactObservation = z.infer<typeof observationSchema>;

const scopeKey = (value: SupplyArtifactScope) =>
  `${value.installationId}\0${value.repositoryId}\0${value.repository}\0${value.headSha}`;
const bindingKey = (
  value: Pick<SupplyArtifactBinding, keyof SupplyArtifactScope | 'digest' | 'findingId'>,
) => `${scopeKey(value)}\0${value.digest}\0${value.findingId}`;
const observationKey = (value: SupplyArtifactObservation) =>
  `${scopeKey(value)}\0${value.digest}\0${value.findingId}\0${value.kind}\0${value.source}\0${value.outcome}`;

/** Correlates caller-authorized bindings with normalized observations. This is not provenance verification. */
export function admitSupplyArtifactObservations(
  scopeInput: unknown,
  bindingsInput: unknown,
  observationsInput: unknown,
  completeInput: unknown,
) {
  const scopeResult = scopeSchema.safeParse(scopeInput);
  const bindingsResult = z.array(bindingSchema).max(10000).safeParse(bindingsInput);
  const observationsResult = z.array(observationSchema).max(10000).safeParse(observationsInput);
  const completeResult = z.boolean().safeParse(completeInput);
  const empty = {
    complete: false,
    evidence: [] as Array<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      findingId: string;
      tier: 1 | 2;
      kind: SupplyArtifactObservation['kind'];
      source: SupplyArtifactObservation['source'];
      outcome: SupplyArtifactObservation['outcome'];
    }>,
  };
  if (
    !scopeResult.success ||
    !bindingsResult.success ||
    !observationsResult.success ||
    !completeResult.success
  )
    return empty;

  const scope = scopeResult.data;
  const bindings = bindingsResult.data;
  const observations = observationsResult.data;
  let accepted = completeResult.data;
  const expectedScope = scopeKey(scope);
  const bindingKeys = new Set<string>();
  const identities = new Set<string>();
  for (const binding of bindings) {
    const identity = bindingKey(binding);
    if (scopeKey(binding) !== expectedScope || bindingKeys.has(identity)) accepted = false;
    bindingKeys.add(identity);
  }
  const evidence: typeof empty.evidence = [];
  for (const observation of observations) {
    const identity = observationKey(observation);
    const matchingBinding = bindingKeys.has(bindingKey(observation));
    if (identities.has(identity) || scopeKey(observation) !== expectedScope || !matchingBinding) {
      accepted = false;
      continue;
    }
    identities.add(identity);
    evidence.push({
      installationId: scope.installationId,
      repositoryId: scope.repositoryId,
      headSha: scope.headSha,
      findingId: observation.findingId,
      tier: observation.kind === 'cosign-verification' ? 1 : 2,
      kind: observation.kind,
      source: observation.source,
      outcome: observation.outcome,
    });
  }
  evidence.sort((a, b) =>
    `${a.findingId}\0${a.kind}\0${a.source}\0${a.outcome}`.localeCompare(
      `${b.findingId}\0${b.kind}\0${b.source}\0${b.outcome}`,
    ),
  );
  return { complete: accepted, evidence };
}
