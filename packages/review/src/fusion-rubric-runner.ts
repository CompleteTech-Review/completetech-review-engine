import { AgentManifestV1Schema, evaluateSpecialistFusion } from '@ctr/core';

/** Offline boundary: callers supply trusted policy, manifests and resolved rubric content. */
export interface FusionRubricInput {
  readonly manifests: readonly unknown[];
  readonly mandatory: readonly string[];
  readonly risk: string;
  readonly sharedContext: string;
  readonly rubrics: readonly {
    readonly agentKey: string;
    readonly ref: { readonly key: string; readonly version: string };
    readonly text: string;
  }[];
}

export interface FusionTurnRequest {
  readonly instructions: string;
  readonly sharedContext: string;
  readonly sections: readonly {
    readonly agentKey: string;
    readonly rubricRef: { readonly key: string; readonly version: string };
    readonly rubric: string;
    readonly instruction: string;
  }[];
}

export type FusionTurn<T> = (request: FusionTurnRequest, signal?: AbortSignal) => Promise<T>;

// Includes structural instructions, references and JSON escaping, measured as UTF-8.
const MAX_REQUEST_BYTES = 256 * 1024;
const INSTRUCTIONS =
  'Evaluate each agent section independently. Attribute every finding only to the agent whose rubric supports it; do not merge ownership.';

export async function runFusionRubrics<T>(
  input: FusionRubricInput,
  turn: FusionTurn<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (
    !Array.isArray(input.manifests) ||
    input.manifests.length < 2 ||
    input.manifests.length > 30 ||
    !Array.isArray(input.rubrics) ||
    input.rubrics.length !== input.manifests.length ||
    typeof input.sharedContext !== 'string'
  )
    throw new Error('Invalid fusion input');
  const manifests = input.manifests.map((manifest) => AgentManifestV1Schema.parse(manifest));
  const eligibility = evaluateSpecialistFusion(
    manifests.map(({ key, fusion }) => ({ key, ...fusion })),
    input.mandatory,
    input.risk,
  );
  if (!eligibility.allowed) throw new Error('Fusion denied');
  const rubrics = new Map<string, FusionRubricInput['rubrics'][number]>();
  for (const rubric of input.rubrics) {
    if (
      !rubric ||
      typeof rubric.agentKey !== 'string' ||
      rubrics.has(rubric.agentKey) ||
      typeof rubric.text !== 'string' ||
      !rubric.text.trim() ||
      !rubric.ref ||
      typeof rubric.ref.key !== 'string' ||
      typeof rubric.ref.version !== 'string'
    ) {
      throw new Error('Invalid fusion rubrics');
    }
    rubrics.set(rubric.agentKey, rubric);
  }
  const sections = eligibility.members.map(({ key }, index) => {
    const rubric = rubrics.get(key);
    const ref = manifests[index]!.rubricRef;
    if (!rubric || rubric.ref.key !== ref.key || rubric.ref.version !== ref.version) {
      throw new Error('Missing or mismatched fusion rubric');
    }
    return {
      agentKey: key,
      rubricRef: { ...ref },
      rubric: rubric.text,
      instruction: `Apply only this rubric for agent ${key}; attribute its findings to ${key}.`,
    };
  });
  const request: FusionTurnRequest = {
    instructions: INSTRUCTIONS,
    sharedContext: input.sharedContext,
    sections,
  };
  if (Buffer.byteLength(JSON.stringify(request), 'utf8') > MAX_REQUEST_BYTES) {
    throw new Error('Fusion input exceeds byte limit');
  }
  signal?.throwIfAborted();
  return turn(request, signal);
}
