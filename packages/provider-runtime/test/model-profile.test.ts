import { describe, expect, it } from 'vitest';
import { getAnthropicTextModelProfile } from '../src/index.js';

describe('source-qualified default-off thinking model profile', () => {
  it.each(['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8'])(
    'admits the documented pinned default-off model %s',
    (modelId) => {
      const profile = getAnthropicTextModelProfile(modelId);
      expect(profile).toEqual({
        profile: 'anthropic-default-off-text/v1',
        modelId,
        thinking: 'default-off',
        verifiedAt: '2026-11-13',
      });
      expect(Object.isFrozen(profile)).toBe(true);
      expect(getAnthropicTextModelProfile(modelId)).toBe(profile);
    },
  );

  it.each([
    'claude-sonnet-5',
    'claude-opus-5-5',
    'claude-mythos-preview',
    'claude-sonnet-4-5',
    'claude-sonnet-4-6-latest',
    'claude-future-model',
    'claude-sonnet-4-6 ',
    '',
    undefined,
    null,
    42,
    { modelId: 'claude-sonnet-4-6', thinking: 'default-off' },
  ])('does not qualify an unsupported value from metadata: %j', (model) => {
    expect(getAnthropicTextModelProfile(model)).toBeUndefined();
  });
});
