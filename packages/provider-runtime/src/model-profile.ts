export interface AnthropicTextModelProfile {
  readonly profile: 'anthropic-default-off-text/v1';
  readonly modelId: string;
  readonly thinking: 'default-off';
  readonly verifiedAt: '2026-11-13';
}

// Deliberately closed source-qualified set, not registry/request assertions.
// References and scope are recorded in docs/architecture/anthropic-provider.md.
const PROFILES: ReadonlyMap<string, Readonly<AnthropicTextModelProfile>> = new Map(
  ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8'].map(
    (modelId) =>
      [
        modelId,
        Object.freeze({
          profile: 'anthropic-default-off-text/v1',
          modelId,
          thinking: 'default-off',
          verifiedAt: '2026-11-13',
        } satisfies AnthropicTextModelProfile),
      ] as const,
  ),
);

/** Eligibility only: no claim of current availability, live conformance or terms approval. */
export function getAnthropicTextModelProfile(
  model: unknown,
): Readonly<AnthropicTextModelProfile> | undefined {
  return typeof model === 'string' ? PROFILES.get(model) : undefined;
}
