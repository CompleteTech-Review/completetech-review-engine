import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';

type SmokeInput = Parameters<typeof runIndependentDualSmoke>[0];
const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const pr = { title: 'Guard empty input', diff: '+ if (!input) return null;' };
const deep = {
  tier: 'deep',
  modelIdentity: 'model-a',
  providerFingerprint: `sha256:${'a'.repeat(64)}`,
};
const verifier = {
  tier: 'verifier',
  modelIdentity: 'model-b',
  providerFingerprint: `sha256:${'b'.repeat(64)}`,
};

describe.each(['sequential', 'concurrent'] as const)(
  '%s dual callback stability',
  (executionMode) => {
    const checkpoints =
      executionMode === 'sequential'
        ? ['select', 'deep', 'select', 'verifier', 'select']
        : ['select', 'deep', 'verifier', 'select'];

    function setup() {
      const calls: string[] = [];
      const replacementSelect = vi.fn(() => [deep, verifier]);
      const replacementTurn = vi.fn(async () => ({
        finding: 'replacement',
        vote: 'agree' as const,
      }));
      function replaceCallbacks(input: SmokeInput) {
        input.select = replacementSelect;
        input.turn = replacementTurn;
      }
      function expectOriginals(input: SmokeInput, expectedCalls = checkpoints) {
        expect(input.select).toBe(replacementSelect);
        expect(input.turn).toBe(replacementTurn);
        expect(replacementSelect).not.toHaveBeenCalled();
        expect(replacementTurn).not.toHaveBeenCalled();
        expect(calls).toEqual(expectedCalls);
      }
      return { calls, replaceCallbacks, expectOriginals };
    }

    it('detects a shared vendor at the next checkpoint after deep replaces both callbacks', async () => {
      const { calls, replaceCallbacks, expectOriginals } = setup();
      let selected = [deep, verifier];
      const input: SmokeInput = {
        document,
        pr,
        executionMode,
        select() {
          calls.push('select');
          return selected;
        },
        async turn({ tier }) {
          calls.push(tier);
          if (tier === 'deep') {
            replaceCallbacks(this);
            selected = [deep, { ...verifier, providerFingerprint: deep.providerFingerprint }];
          }
          return { finding: tier, vote: 'agree' };
        },
      };

      await expect(runIndependentDualSmoke(input)).rejects.toThrow(
        'Invalid independent vote selections',
      );
      expectOriginals(
        input,
        executionMode === 'sequential' ? ['select', 'deep', 'select'] : checkpoints,
      );
    });

    it('rejects a changed vendor even when deep installs a selector returning the initial pair', async () => {
      const { calls, replaceCallbacks, expectOriginals } = setup();
      let selected = [deep, verifier];
      const input: SmokeInput = {
        document,
        pr,
        executionMode,
        select() {
          calls.push('select');
          return selected;
        },
        async turn({ tier }) {
          calls.push(tier);
          if (tier === 'deep') {
            replaceCallbacks(this);
          } else {
            await Promise.resolve();
            selected = [deep, { ...verifier, providerFingerprint: `sha256:${'c'.repeat(64)}` }];
          }
          return { finding: tier, vote: 'agree' };
        },
      };

      await expect(runIndependentDualSmoke(input)).rejects.toThrow(
        'Selections changed during smoke run',
      );
      expectOriginals(input);
    });

    it('captures both methods before the first selection and keeps votes when the pair reverses', async () => {
      const { calls, replaceCallbacks, expectOriginals } = setup();
      const input: SmokeInput = {
        document,
        pr,
        executionMode,
        select() {
          calls.push('select');
          if (calls.length === 1) {
            replaceCallbacks(this);
            return [deep, verifier];
          }
          return [verifier, deep];
        },
        async turn({ tier }) {
          calls.push(tier);
          return { finding: tier, vote: tier === 'deep' ? 'agree' : 'disagree' };
        },
      };

      const { consensus } = await runIndependentDualSmoke(input);
      expectOriginals(input);
      expect(consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote])).toEqual([
        ['deep', 'agree'],
        ['verifier', 'disagree'],
      ]);
      expect(consensus?.outcome).toBe('unresolved');
    });

    it('runs the original verifier and final check after deep replaces both callbacks and rejects', async () => {
      const { calls, replaceCallbacks, expectOriginals } = setup();
      const input: SmokeInput = {
        document,
        pr,
        executionMode,
        select() {
          calls.push('select');
          return [deep, verifier];
        },
        async turn({ tier }) {
          calls.push(tier);
          if (tier === 'deep') {
            replaceCallbacks(this);
            throw new Error('synthetic failure');
          }
          return { finding: tier, vote: 'agree' };
        },
      };

      const { consensus, graph } = await runIndependentDualSmoke(input);
      expectOriginals(input);
      expect(consensus).toBeNull();
      expect(graph.prevented).toEqual(['consensus', 'finish']);
    });
  },
);
