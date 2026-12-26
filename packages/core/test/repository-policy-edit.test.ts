import { describe, expect, it } from 'vitest';
import { prepareRepositoryPolicyEdit } from '../src/repository-policy-edit.js';

const inherited = [
  { scope: 'organization' as const, version: 'org-1', values: { minimumConfidence: 0.8 } },
];

describe('repository policy edit preparation', () => {
  it.each(['pull-request', 'server-override'] as const)(
    'prepares the explicitly permitted %s choice',
    (choice) => {
      const input = { schemaVersion: 1, thresholds: { minimumConfidence: 0.9 } };
      const result = prepareRepositoryPolicyEdit(choice, [choice], input, 'base-1', inherited);
      expect(result.choice).toBe(choice);
      expect(result.configuration).toEqual(input);
      expect(result.policy.values.minimumConfidence).toBe(0.9);
      input.thresholds.minimumConfidence = 0.1;
      expect(result.configuration.thresholds?.minimumConfidence).toBe(0.9);
    },
  );

  it.each(['pull-request', 'server-override'] as const)(
    'rejects a disallowed %s choice without choosing an alternative',
    (choice) => {
      expect(() =>
        prepareRepositoryPolicyEdit(choice, [], { schemaVersion: 1 }, 'base', inherited),
      ).toThrow();
    },
  );

  it('rejects missing or unknown choices and invalid mode policy', () => {
    for (const [choice, allowed] of [
      [undefined, ['pull-request']],
      ['other', ['other']],
      ['pull-request', ['pull-request', 'other']],
    ] as const) {
      expect(() =>
        prepareRepositoryPolicyEdit(choice, allowed, { schemaVersion: 1 }, 'base', inherited),
      ).toThrow();
    }
  });

  it('rejects malformed configuration and attempts to weaken inherited policy', () => {
    for (const configuration of [
      { schemaVersion: 2 },
      { schemaVersion: 1, thresholds: { minimumConfidence: 0.1 } },
    ]) {
      expect(() =>
        prepareRepositoryPolicyEdit(
          'pull-request',
          ['pull-request'],
          configuration,
          'base',
          inherited,
        ),
      ).toThrow();
    }
  });
});
