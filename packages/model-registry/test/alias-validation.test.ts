import { describe, expect, it } from 'vitest';
import { validateModelAliases } from '../src/index.js';

const requirements = [
  { alias: 'review', capabilities: ['structuredOutput'] as const },
  { alias: 'fast', capabilities: ['streaming'] as const },
];
const models = [
  {
    alias: 'review',
    model: 'review-model-v1',
    capabilities: { streaming: false, structuredOutput: true },
  },
  {
    alias: 'fast',
    model: 'fast-model-v2',
    capabilities: { streaming: true, structuredOutput: false },
  },
];

describe('model alias validation', () => {
  it('accepts every available alias with the required capabilities and returns copied selections', () => {
    const result = validateModelAliases(requirements, models);
    expect(result).toEqual([
      { alias: 'review', model: 'review-model-v1' },
      { alias: 'fast', model: 'fast-model-v2' },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
    models[0]!.model = 'changed';
    expect(result[0]!.model).toBe('review-model-v1');
    models[0]!.model = 'review-model-v1';
  });
  it('names a missing alias and denies the entire selection', () => {
    expect(() => validateModelAliases(requirements, [models[0]!])).toThrow('fast');
  });
  it('names the model and missing capability', () => {
    expect(() =>
      validateModelAliases([{ alias: 'review', capabilities: ['streaming'] }], models),
    ).toThrow(/review-model-v1.*streaming/);
  });
  it('rejects ambiguous aliases, malformed snapshots and unknown capabilities', () => {
    expect(() => validateModelAliases(requirements, [...models, models[0]!])).toThrow();
    expect(() => validateModelAliases([...requirements, requirements[0]!], models)).toThrow();
    expect(() =>
      validateModelAliases(requirements, [
        { ...models[0]!, capabilities: { streaming: true } } as (typeof models)[0],
      ]),
    ).toThrow();
    expect(() =>
      validateModelAliases([{ alias: 'review', capabilities: ['tools'] as never }], models),
    ).toThrow();
    expect(() => validateModelAliases(requirements, null as never)).toThrow();
  });
  it('allows no requirements and does not expose mutable inputs', () => {
    expect(validateModelAliases([], [])).toEqual([]);
  });
});
