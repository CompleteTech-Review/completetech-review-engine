import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  validateAliasPoolMapping,
  type AliasPoolValidationInput,
  type TrustedAliasPoolSnapshotEntry,
} from '../src/alias-pool-validation.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;

it('documents the snapshot fields retained for alias capability validation', () => {
  const documentation = readFileSync(
    new URL('../../../docs/architecture/alias-pool-validation.md', import.meta.url),
    'utf8',
  );

  expect(documentation).toMatch(
    /snapshot entries reduced to `alias`,\s*`model`, and `capabilities`/,
  );
  expect(documentation).toContain('`modelIdentity` and `providerFingerprint` are');
  expect(documentation).not.toContain('capability-stripped snapshot entries');
});

function baseSnapshot(): TrustedAliasPoolSnapshotEntry[] {
  return [
    {
      alias: 'deep-primary',
      model: 'alpha-deep-v1',
      modelIdentity: 'canon-alpha-deep',
      providerFingerprint: vendorA,
      capabilities: { streaming: true, structuredOutput: true },
    },
    {
      alias: 'deep-fallback',
      model: 'alpha-deep-v2',
      modelIdentity: 'canon-alpha-deep-v2',
      providerFingerprint: vendorA,
      capabilities: { streaming: true, structuredOutput: true },
    },
    {
      alias: 'verifier-primary',
      model: 'beta-verify-v1',
      modelIdentity: 'canon-beta-verify',
      providerFingerprint: vendorB,
      capabilities: { streaming: true, structuredOutput: true },
    },
  ];
}

function baseInput(): AliasPoolValidationInput {
  return {
    tiers: [
      { tier: 'deep', primary: 'deep-primary', fallbacks: ['deep-fallback'] },
      { tier: 'verifier', primary: 'verifier-primary', fallbacks: [] },
    ],
    requirements: [
      { alias: 'deep-primary', capabilities: ['streaming'] },
      { alias: 'deep-fallback', capabilities: ['structuredOutput'] },
      { alias: 'verifier-primary', capabilities: ['structuredOutput'] },
    ],
    snapshot: baseSnapshot(),
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  };
}

describe('validateAliasPoolMapping', () => {
  it('accepts a valid pool with repeated alias requirements across tiers and returns frozen data', () => {
    const input = baseInput();
    const mutableSnapshot = baseSnapshot();
    const repeatedInput: AliasPoolValidationInput = {
      ...input,
      requirements: [
        { alias: 'deep-primary', capabilities: ['streaming'] },
        { alias: 'deep-primary', capabilities: ['structuredOutput'] },
        { alias: 'deep-fallback', capabilities: ['structuredOutput'] },
        { alias: 'verifier-primary', capabilities: ['streaming'] },
        { alias: 'verifier-primary', capabilities: ['structuredOutput'] },
      ],
      snapshot: mutableSnapshot,
    };
    const before = JSON.stringify(repeatedInput);

    const result = validateAliasPoolMapping(repeatedInput);

    expect(JSON.stringify(repeatedInput)).toBe(before);
    expect(result.tiers).toEqual([
      { tier: 'deep', primary: 'deep-primary', fallbacks: ['deep-fallback'] },
      { tier: 'verifier', primary: 'verifier-primary', fallbacks: [] },
    ]);
    expect(result.aliases).toEqual([
      {
        alias: 'deep-primary',
        model: 'alpha-deep-v1',
        modelIdentity: 'canon-alpha-deep',
        providerFingerprint: vendorA,
      },
      {
        alias: 'deep-fallback',
        model: 'alpha-deep-v2',
        modelIdentity: 'canon-alpha-deep-v2',
        providerFingerprint: vendorA,
      },
      {
        alias: 'verifier-primary',
        model: 'beta-verify-v1',
        modelIdentity: 'canon-beta-verify',
        providerFingerprint: vendorB,
      },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.aliases)).toBe(true);
    expect(Object.isFrozen(result.aliases[0])).toBe(true);
    expect(Object.isFrozen(result.tiers)).toBe(true);
    expect(Object.isFrozen(result.tiers[0])).toBe(true);
    expect(Object.isFrozen(result.tiers[0]!.fallbacks)).toBe(true);

    mutableSnapshot[0]!.model = 'mutated';
    expect(result.aliases[0]!.model).toBe('alpha-deep-v1');
  });

  it('rejects different aliases pointing at one underlying model across vendors', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot[2] = {
      alias: 'verifier-primary',
      model: 'completely-different-route-name',
      modelIdentity: 'canon-alpha-deep',
      providerFingerprint: vendorB,
      capabilities: { streaming: true, structuredOutput: true },
    };

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot,
      }),
    ).toThrow(TypeError);
  });

  it('rejects a fallback sharing the verifier vendor fingerprint', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot[1] = {
      alias: 'deep-fallback',
      model: 'alpha-fallback-via-b',
      modelIdentity: 'canon-alpha-fallback-b',
      providerFingerprint: vendorB,
      capabilities: { streaming: true, structuredOutput: true },
    };

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot,
      }),
    ).toThrow(TypeError);
  });

  it('rejects a missing structuredOutput capability and names the model and capability', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot[2] = {
      ...snapshot[2]!,
      capabilities: { streaming: true, structuredOutput: false },
    };

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot,
      }),
    ).toThrow(/beta-verify-v1.*structuredOutput/);
  });

  it('combines repeated requirements so a missing capability on a later entry is caught', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot[0] = {
      ...snapshot[0]!,
      capabilities: { streaming: true, structuredOutput: false },
    };

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        requirements: [
          { alias: 'deep-primary', capabilities: ['streaming'] },
          { alias: 'deep-primary', capabilities: ['structuredOutput'] },
        ],
        snapshot,
      }),
    ).toThrow(/alpha-deep-v1.*structuredOutput/);
  });

  it('validates every primary and fallback alias even when omitted from requirements', () => {
    const input = baseInput();
    expect(() =>
      validateAliasPoolMapping({
        ...input,
        requirements: [{ alias: 'deep-primary', capabilities: ['streaming'] }],
        snapshot: baseSnapshot().filter((entry) => entry.alias !== 'deep-fallback'),
      }),
    ).toThrow(/deep-fallback/);

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        requirements: [],
        snapshot: baseSnapshot().filter((entry) => entry.alias !== 'verifier-primary'),
      }),
    ).toThrow(/verifier-primary/);
  });

  it('rejects duplicate aliases in the snapshot before evaluating independence', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot.push({ ...snapshot[0]! });

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot,
      }),
    ).toThrow(/Duplicate model alias.*deep-primary/);
  });

  it('rejects inconsistent model identity references for the same resolved model', () => {
    const input = baseInput();
    const snapshot = baseSnapshot();
    snapshot[2] = {
      alias: 'verifier-primary',
      model: 'alpha-deep-v1',
      modelIdentity: 'canon-beta-different',
      providerFingerprint: vendorB,
      capabilities: { streaming: true, structuredOutput: true },
    };

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot,
      }),
    ).toThrow(/Inconsistent model identity.*alpha-deep-v1/);
  });

  it('does not infer identities from similar alias or model names', () => {
    const snapshot: TrustedAliasPoolSnapshotEntry[] = [
      {
        alias: 'same-model-v1',
        model: 'shared-name-1',
        modelIdentity: 'canon-distinct-1',
        providerFingerprint: vendorA,
        capabilities: { streaming: true, structuredOutput: true },
      },
      {
        alias: 'same-model-v2',
        model: 'shared-name-2',
        modelIdentity: 'canon-distinct-2',
        providerFingerprint: vendorB,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ];

    const result = validateAliasPoolMapping({
      tiers: [
        { tier: 'deep', primary: 'same-model-v1', fallbacks: [] },
        { tier: 'verifier', primary: 'same-model-v2', fallbacks: [] },
      ],
      requirements: [
        { alias: 'same-model-v1', capabilities: ['structuredOutput'] },
        { alias: 'same-model-v2', capabilities: ['structuredOutput'] },
      ],
      snapshot,
      vendorPairs: [{ first: 'deep', second: 'verifier' }],
    });

    expect(result.aliases).toHaveLength(2);
  });

  it('rejects duplicate tiers, empty tiers, missing vendor pair tiers, malformed inputs, and extra fields', () => {
    const input = baseInput();
    expect(() =>
      validateAliasPoolMapping({
        ...input,
        tiers: [input.tiers[0]!, input.tiers[0]!],
      }),
    ).toThrow(/Duplicate tier/);

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        tiers: [],
      }),
    ).toThrow();

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        vendorPairs: [{ first: 'deep', second: 'missing-tier' }],
      }),
    ).toThrow();

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot: [
          {
            ...baseSnapshot()[0]!,
            providerFingerprint: 'not-a-sha256',
          },
          ...baseSnapshot().slice(1),
        ],
      }),
    ).toThrow();

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        requirements: [{ alias: 'deep-primary', capabilities: ['unknown' as never] }],
      }),
    ).toThrow();

    expect(() =>
      validateAliasPoolMapping({
        ...input,
        extra: true,
      } as unknown as AliasPoolValidationInput),
    ).toThrow();
  });
});
