import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runTripleConsensusSmoke } from '../src/triple-consensus-workflow-smoke.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);

const tiers = ['deep', 'verifier', 'third'] as const;
const pr = { title: 'Selection observation', diff: '+ const ok = true;' };

type Vote = 'agree' | 'disagree' | 'abstain';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSelections(): IndependentVoteSelection[] {
  return tiers.map((tier, index) => ({
    tier,
    modelIdentity: `synthetic-model-${index}`,
    providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
  }));
}

function makeSingleReadSelection(
  values: IndependentVoteSelection,
  onRead?: (field: keyof IndependentVoteSelection, count: number) => void,
  override?: (field: keyof IndependentVoteSelection, count: number) => string,
): { selection: IndependentVoteSelection; counts: Record<keyof IndependentVoteSelection, number> } {
  const counts: Record<keyof IndependentVoteSelection, number> = {
    tier: 0,
    modelIdentity: 0,
    providerFingerprint: 0,
  };
  const read = (field: keyof IndependentVoteSelection) => {
    counts[field] += 1;
    onRead?.(field, counts[field]);
    if (override) return override(field, counts[field]);
    return values[field];
  };
  return {
    selection: {
      get tier() {
        return read('tier');
      },
      get modelIdentity() {
        return read('modelIdentity');
      },
      get providerFingerprint() {
        return read('providerFingerprint');
      },
    },
    counts,
  };
}

describe('triple consensus selection observation', () => {
  it('captures each selection field once per check even if later tier reads change', async () => {
    const initialWrapped = makeSelections().map((values, index) =>
      makeSingleReadSelection(values, undefined, (field, count) => {
        if (field === 'tier' && count > 1) return index === 0 ? 'verifier' : 'unexpected';
        return values[field];
      }),
    );
    const finalWrapped = makeSelections().map((values, index) =>
      makeSingleReadSelection(values, undefined, (field, count) => {
        if (field === 'tier' && count > 1) return index === 2 ? 'deep' : 'unexpected';
        return values[field];
      }),
    );

    let selectCalls = 0;
    const select = vi.fn(() => {
      selectCalls += 1;
      return (selectCalls === 1 ? initialWrapped : finalWrapped).map((entry) => entry.selection);
    });
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));

    const result = await runTripleConsensusSmoke({ document, pr, select, turn });

    expect(select).toHaveBeenCalledTimes(2);
    expect(turn).toHaveBeenCalledTimes(3);
    expect(result.consensus?.outcome).toBe('accepted');
    for (const entry of [...initialWrapped, ...finalWrapped]) {
      expect(entry.counts).toEqual({
        tier: 1,
        modelIdentity: 1,
        providerFingerprint: 1,
      });
    }
  });

  it('uses the captured tier for both coverage and independence when tier changes after first read', async () => {
    const base = makeSelections();
    const initial = base.map((values, index) =>
      makeSingleReadSelection(values, undefined, (field, count) => {
        if (field === 'tier' && index === 1) {
          return count === 1 ? 'verifier' : 'deep';
        }
        return values[field];
      }),
    );
    const final = base.map((values) => makeSingleReadSelection(values));
    let calls = 0;
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));

    const result = await runTripleConsensusSmoke({
      document,
      pr,
      select: () => {
        calls += 1;
        return (calls === 1 ? initial : final).map((entry) => entry.selection);
      },
      turn,
    });

    expect(result.consensus?.outcome).toBe('accepted');
    expect(turn).toHaveBeenCalledTimes(3);
    for (const entry of [...initial, ...final]) {
      expect(entry.counts.tier).toBe(1);
    }
  });

  it('rejects an initially invalid tier even if later reads would return a valid tier', async () => {
    const base = makeSelections();
    const unstable = base.map((values, index) =>
      makeSingleReadSelection(values, undefined, (field, count) => {
        if (field === 'tier' && index === 1) {
          return count === 1 ? 'deep' : 'verifier';
        }
        return values[field];
      }),
    );
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));

    await expect(
      runTripleConsensusSmoke({
        document,
        pr,
        select: () => unstable.map((entry) => entry.selection),
        turn,
      }),
    ).rejects.toThrow('Invalid tier selections');
    expect(turn).not.toHaveBeenCalled();
    for (const entry of unstable) {
      expect(entry.counts.tier).toBe(1);
    }
  });

  it.each([
    ['duplicate deep', ['deep', 'deep', 'third']],
    ['duplicate verifier', ['deep', 'verifier', 'verifier']],
    ['duplicate third', ['third', 'verifier', 'third']],
    ['absent third', ['deep', 'verifier']],
    ['unknown tier', ['deep', 'verifier', 'other']],
    ['too many entries', ['deep', 'verifier', 'third', 'extra']],
  ] as const)(
    'rejects %s on initial selection without invoking turns',
    async (_label, badTiers) => {
      const base = makeSelections();
      const selections = badTiers.map((tier, index) => ({
        tier,
        modelIdentity: `synthetic-model-${index}`,
        providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
      }));
      const turn = vi.fn(async () => ({ vote: 'agree' as const }));

      await expect(
        runTripleConsensusSmoke({
          document,
          pr,
          select: () => (selections.length === 0 ? base : selections),
          turn,
        }),
      ).rejects.toThrow('Invalid tier selections');
      expect(turn).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['duplicate deep', ['deep', 'deep', 'third']],
    ['absent verifier', ['deep', 'third']],
    ['unknown tier', ['deep', 'verifier', 'fallback']],
    ['null element', ['deep', 'verifier', null]],
  ] as const)(
    'rejects %s on final selection after turns settle without producing consensus',
    async (_label, badTiers) => {
      let calls = 0;
      const turn = vi.fn(async () => ({ vote: 'agree' as const }));
      const select = () => {
        calls += 1;
        if (calls === 1) return makeSelections();
        return badTiers.map((tier, index) =>
          tier === null
            ? (null as unknown as IndependentVoteSelection)
            : {
                tier,
                modelIdentity: `synthetic-model-${index}`,
                providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
              },
        );
      };

      await expect(runTripleConsensusSmoke({ document, pr, select, turn })).rejects.toThrow(
        'Invalid tier selections',
      );
      expect(turn).toHaveBeenCalledTimes(3);
    },
  );

  it('accepts different object order with identical bindings across initial and final checks', async () => {
    const initial = makeSelections();
    const reordered = [initial[2]!, initial[0]!, initial[1]!].map((entry) => ({ ...entry }));
    let calls = 0;
    const select = vi.fn(() => {
      calls += 1;
      return calls === 1 ? initial : reordered;
    });
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));

    const result = await runTripleConsensusSmoke({ document, pr, select, turn });

    expect(select).toHaveBeenCalledTimes(2);
    expect(turn).toHaveBeenCalledTimes(3);
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.completed).toContain('finish');
  });

  it('rejects a changed provider fingerprint during delayed turn completion without consensus', async () => {
    const deferred = Object.fromEntries(
      tiers.map((tier) => [tier, createDeferred<{ vote: Vote }>()]),
    ) as Record<(typeof tiers)[number], ReturnType<typeof createDeferred<{ vote: Vote }>>>;

    let current = makeSelections();
    const select = vi.fn(() => current);
    const turn = vi.fn(({ tier }: { tier: (typeof tiers)[number] }) => deferred[tier].promise);

    const run = runTripleConsensusSmoke({ document, pr, select, turn });

    expect(select).toHaveBeenCalledTimes(1);
    deferred.deep.resolve({ vote: 'agree' });
    await Promise.resolve();

    current = makeSelections().map((entry) =>
      entry.tier === 'verifier'
        ? { ...entry, providerFingerprint: `sha256:${'9'.repeat(64)}` }
        : entry,
    );

    deferred.verifier.resolve({ vote: 'agree' });
    await Promise.resolve();
    deferred.third.resolve({ vote: 'agree' });

    await expect(run).rejects.toThrow('Selections changed during smoke run');
    expect(select).toHaveBeenCalledTimes(2);
    expect(turn).toHaveBeenCalledTimes(3);
  });

  it('rejects a malformed initial entry without invoking turns', async () => {
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));
    const sparse = makeSelections();
    sparse[1] = undefined as unknown as IndependentVoteSelection;

    await expect(
      runTripleConsensusSmoke({
        document,
        pr,
        select: () => sparse,
        turn,
      }),
    ).rejects.toThrow('Invalid tier selections');
    expect(turn).not.toHaveBeenCalled();
  });
});
