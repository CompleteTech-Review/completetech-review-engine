import { describe, expect, it } from 'vitest';
import {
  allocateFusionCalls,
  type AllocationManifest,
  type FusionCallAllocation,
} from '../src/fusion-call-allocation.js';

const PROTECTED_KEYS = ['data-guard', 'threat-sentinel', 'trust-keeper', 'ship-ready'] as const;

const agent = (key: string, eligible = true): AllocationManifest => ({
  key,
  fusion: { eligible, attribution: 'per-agent' },
});

const frozenAgent = (key: string, eligible = true): AllocationManifest =>
  Object.freeze({
    key,
    fusion: Object.freeze({ eligible, attribution: 'per-agent' as const }),
  });

function assertConsistentPlan(
  result: FusionCallAllocation,
  selectedKeys: readonly string[],
  mandatoryKeys: readonly string[],
): asserts result is Extract<FusionCallAllocation, { readonly ok: true }> {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('expected ok allocation');

  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.calls)).toBe(true);

  const indexOf = new Map(selectedKeys.map((key, index) => [key, index]));
  const seen: string[] = [];
  const mandatorySet = new Set(mandatoryKeys);
  const protectedSet = new Set<string>(PROTECTED_KEYS);
  let previousFirstIndex = -1;

  for (const call of result.calls) {
    expect(Object.isFrozen(call)).toBe(true);
    expect(Object.isFrozen(call.members)).toBe(true);
    expect(call.members.length).toBeGreaterThan(0);
    expect(call.kind).toBe(call.members.length > 1 ? 'fusion' : 'dedicated');

    let previousMemberIndex = -1;
    for (const member of call.members) {
      const idx = indexOf.get(member);
      expect(idx).toBeDefined();
      expect(idx!).toBeGreaterThan(previousMemberIndex);
      previousMemberIndex = idx!;
      seen.push(member);

      if (mandatorySet.has(member) || protectedSet.has(member)) {
        expect(call).toEqual({ kind: 'dedicated', members: [member] });
      }
    }

    const firstIndex = indexOf.get(call.members[0]!)!;
    expect(firstIndex).toBeGreaterThan(previousFirstIndex);
    previousFirstIndex = firstIndex;
  }

  expect(seen).toHaveLength(selectedKeys.length);
  expect(new Set(seen)).toEqual(new Set(selectedKeys));
}

describe('fusion call allocation input consistency', () => {
  describe('ordinary frozen input controls', () => {
    const frozenSelected = Object.freeze([
      frozenAgent('clean-code'),
      frozenAgent('data-guard'),
      frozenAgent('doc-smith'),
      frozenAgent('threat-sentinel'),
      frozenAgent('test-pilot'),
      frozenAgent('trust-keeper'),
      frozenAgent('ship-ready'),
      frozenAgent('api-shield', false),
    ]);
    const selectedKeys = frozenSelected.map(({ key }) => key);
    const mandatory = Object.freeze(['test-pilot']);
    const groups = Object.freeze([Object.freeze([...selectedKeys])]);

    it('allocates fused and dedicated calls consistently from deeply frozen inputs on low risk', () => {
      const result = allocateFusionCalls(frozenSelected, mandatory, 'low', groups);
      assertConsistentPlan(result, selectedKeys, mandatory);
      expect(result.calls).toEqual([
        { kind: 'fusion', members: ['clean-code', 'doc-smith'] },
        { kind: 'dedicated', members: ['data-guard'] },
        { kind: 'dedicated', members: ['threat-sentinel'] },
        { kind: 'dedicated', members: ['test-pilot'] },
        { kind: 'dedicated', members: ['trust-keeper'] },
        { kind: 'dedicated', members: ['ship-ready'] },
        { kind: 'dedicated', members: ['api-shield'] },
      ]);
    });

    it('retains existing risk rules by keeping all calls dedicated for non-low or unknown risk', () => {
      for (const risk of [undefined, null, 'unknown', 'high', 'LOW']) {
        const result = allocateFusionCalls(frozenSelected, mandatory, risk, groups);
        assertConsistentPlan(result, selectedKeys, mandatory);
        expect(result.calls).toEqual(
          selectedKeys.map((key) => ({ kind: 'dedicated', members: [key] })),
        );
      }
    });

    it('accepts an explicitly empty frozen selection, mandatory list and group list', () => {
      const result = allocateFusionCalls(
        Object.freeze([]),
        Object.freeze([]),
        'low',
        Object.freeze([]),
      );
      assertConsistentPlan(result, [], []);
      expect(result.calls).toEqual([]);
    });
  });

  describe('mutations triggered by later input reads', () => {
    it('ignores a later manifest read mutating an earlier manifest key', () => {
      const first: { key: string; fusion: { eligible: boolean; attribution: 'per-agent' } } = {
        key: 'clean-code',
        fusion: { eligible: true, attribution: 'per-agent' },
      };
      const second: AllocationManifest = {
        get key() {
          first.key = 'data-guard';
          return 'doc-smith';
        },
        fusion: { eligible: true, attribution: 'per-agent' },
      };

      const result = allocateFusionCalls([first, second], [], 'low', [['clean-code', 'doc-smith']]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(result.calls).toEqual([{ kind: 'fusion', members: ['clean-code', 'doc-smith'] }]);
    });

    it('ignores a later manifest read flipping an earlier eligibility flag from false to true', () => {
      const first = agent('clean-code', false) as {
        key: string;
        fusion: { eligible: boolean; attribution: 'per-agent' };
      };
      const second: AllocationManifest = {
        get key() {
          first.fusion.eligible = true;
          return 'doc-smith';
        },
        fusion: { eligible: true, attribution: 'per-agent' },
      };

      const result = allocateFusionCalls([first, second], [], 'low', [['clean-code', 'doc-smith']]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(result.calls).toEqual([
        { kind: 'dedicated', members: ['clean-code'] },
        { kind: 'dedicated', members: ['doc-smith'] },
      ]);
    });

    it('ignores a later manifest read flipping an earlier eligibility flag from true to false', () => {
      const first = agent('clean-code', true) as {
        key: string;
        fusion: { eligible: boolean; attribution: 'per-agent' };
      };
      const second: AllocationManifest = {
        get key() {
          first.fusion.eligible = false;
          return 'doc-smith';
        },
        fusion: { eligible: true, attribution: 'per-agent' },
      };

      const result = allocateFusionCalls([first, second], [], 'low', [['clean-code', 'doc-smith']]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(result.calls).toEqual([{ kind: 'fusion', members: ['clean-code', 'doc-smith'] }]);
    });

    it('ignores mandatory reads mutating selected manifest references, eligibility and mandatory itself', () => {
      const selected: {
        key: string;
        fusion: { eligible: boolean; attribution: 'per-agent' };
      }[] = [agent('clean-code', false), agent('doc-smith', true), agent('test-pilot', true)];
      const mandatory: string[] = [];
      Object.defineProperty(mandatory, '0', {
        enumerable: true,
        configurable: true,
        get() {
          selected[0]!.fusion.eligible = true;
          selected[1] = agent('data-guard', true);
          return 'test-pilot';
        },
      });
      mandatory.length = 1;

      const result = allocateFusionCalls(selected, mandatory, 'low', [
        ['clean-code', 'doc-smith', 'test-pilot'],
      ]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith', 'test-pilot'], ['test-pilot']);
      expect(result.calls).toEqual([
        { kind: 'dedicated', members: ['clean-code'] },
        { kind: 'dedicated', members: ['doc-smith'] },
        { kind: 'dedicated', members: ['test-pilot'] },
      ]);
    });

    it('keeps a mandatory agent dedicated when its array mutates after initial validation', () => {
      const selected = [agent('clean-code'), agent('doc-smith'), agent('test-pilot')];
      const mandatory: string[] = [];
      let reads = 0;
      Object.defineProperty(mandatory, '0', {
        enumerable: true,
        configurable: true,
        get() {
          reads++;
          return reads === 1 ? 'test-pilot' : 'arch-guard';
        },
      });
      mandatory.length = 1;

      const result = allocateFusionCalls(selected, mandatory, 'low', [
        ['clean-code', 'doc-smith', 'test-pilot'],
      ]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith', 'test-pilot'], ['test-pilot']);
      expect(reads).toBe(1);
      expect(result.calls).toEqual([
        { kind: 'fusion', members: ['clean-code', 'doc-smith'] },
        { kind: 'dedicated', members: ['test-pilot'] },
      ]);
    });

    it('ignores group reads mutating an earlier manifest or earlier group membership', () => {
      const first = agent('clean-code', true) as {
        key: string;
        fusion: { eligible: boolean; attribution: 'per-agent' };
      };
      const selected = [first, agent('doc-smith'), agent('test-pilot'), agent('data-guard')];
      const firstGroup = ['clean-code', 'doc-smith'];
      const secondGroup: string[] = [];
      Object.defineProperty(secondGroup, '0', {
        enumerable: true,
        configurable: true,
        get() {
          first.fusion.eligible = false;
          firstGroup[0] = 'data-guard';
          return 'test-pilot';
        },
      });
      secondGroup.length = 1;

      const result = allocateFusionCalls(selected, [], 'low', [firstGroup, secondGroup]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith', 'test-pilot', 'data-guard'], []);
      expect(result.calls).toEqual([
        { kind: 'fusion', members: ['clean-code', 'doc-smith'] },
        { kind: 'dedicated', members: ['test-pilot'] },
        { kind: 'dedicated', members: ['data-guard'] },
      ]);
    });
  });

  describe('repeated iteration and getter substitution defenses', () => {
    it('does not substitute agents when Symbol.iterator yields a different roster on later iterations', () => {
      const firstRoster = [agent('clean-code'), agent('doc-smith')];
      const secondRoster = [agent('data-guard'), agent('threat-sentinel')];
      const selected = [...firstRoster];
      let iteratorCalls = 0;
      Object.defineProperty(selected, Symbol.iterator, {
        value() {
          iteratorCalls++;
          const source = iteratorCalls === 1 ? firstRoster : secondRoster;
          return source[Symbol.iterator]();
        },
      });

      const result = allocateFusionCalls(selected, [], 'low', [['clean-code', 'doc-smith']]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(result.calls).toEqual([{ kind: 'fusion', members: ['clean-code', 'doc-smith'] }]);
    });

    it('reads each selected index only once even if a getter swaps the manifest on later reads', () => {
      const selected: AllocationManifest[] = [agent('clean-code'), agent('doc-smith')];
      let reads = 0;
      Object.defineProperty(selected, '0', {
        enumerable: true,
        configurable: true,
        get() {
          reads++;
          return reads === 1 ? agent('clean-code') : agent('threat-sentinel');
        },
      });

      const result = allocateFusionCalls(selected, [], 'low', [['clean-code', 'doc-smith']]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(reads).toBe(1);
      expect(result.calls).toEqual([{ kind: 'fusion', members: ['clean-code', 'doc-smith'] }]);
    });

    it('reads manifest.key only once even if a getter returns a different key on later reads', () => {
      let keyReads = 0;
      const flaky: AllocationManifest = {
        get key() {
          keyReads++;
          return keyReads === 1 ? 'clean-code' : 'arch-guard';
        },
        fusion: { eligible: true, attribution: 'per-agent' },
      };

      const result = allocateFusionCalls([flaky, agent('doc-smith')], [], 'low', [
        ['clean-code', 'doc-smith'],
      ]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(keyReads).toBe(1);
      expect(result.calls).toEqual([{ kind: 'fusion', members: ['clean-code', 'doc-smith'] }]);
    });

    it('reads manifest.fusion.eligible only once even if a getter flips it on later reads', () => {
      let eligibleReads = 0;
      const flaky: AllocationManifest = {
        key: 'clean-code',
        fusion: {
          get eligible() {
            eligibleReads++;
            return eligibleReads !== 1;
          },
          attribution: 'per-agent',
        },
      };

      const result = allocateFusionCalls([flaky, agent('doc-smith')], [], 'low', [
        ['clean-code', 'doc-smith'],
      ]);
      assertConsistentPlan(result, ['clean-code', 'doc-smith'], []);
      expect(eligibleReads).toBe(1);
      expect(result.calls).toEqual([
        { kind: 'dedicated', members: ['clean-code'] },
        { kind: 'dedicated', members: ['doc-smith'] },
      ]);
    });
  });

  describe('invalid and inconsistent selection rejections', () => {
    it('rejects sparse arrays, non-array inputs, invalid lengths and throwing getters', () => {
      const sparse = new Array<AllocationManifest>(1);
      expect(allocateFusionCalls(sparse, [], 'low', [])).toEqual({ ok: false });

      expect(
        allocateFusionCalls('invalid' as unknown as readonly AllocationManifest[], [], 'low', []),
      ).toEqual({ ok: false });

      const hugeSparseGroups = new Array<readonly string[]>(100);
      expect(allocateFusionCalls([agent('clean-code')], [], 'low', hugeSparseGroups)).toEqual({
        ok: false,
      });

      const throwing: AllocationManifest = {
        get key(): string {
          throw new Error('boom');
        },
        fusion: { eligible: true, attribution: 'per-agent' },
      };
      expect(allocateFusionCalls([throwing], [], 'low', [])).toEqual({ ok: false });
    });

    it('rejects duplicate, unknown and malformed manifests, mandatory entries and groups', () => {
      const valid = [agent('clean-code'), agent('doc-smith')];
      expect(
        allocateFusionCalls([agent('clean-code'), agent('clean-code')], [], 'low', []),
      ).toEqual({ ok: false });
      expect(allocateFusionCalls([agent('unknown-agent')], [], 'low', [])).toEqual({ ok: false });
      expect(
        allocateFusionCalls(
          [
            {
              key: 'clean-code',
              fusion: { eligible: 'yes', attribution: 'per-agent' },
            } as unknown as AllocationManifest,
          ],
          [],
          'low',
          [],
        ),
      ).toEqual({ ok: false });
      expect(allocateFusionCalls(valid, ['missing-agent'], 'low', [])).toEqual({ ok: false });
      expect(allocateFusionCalls(valid, ['clean-code', 'clean-code'], 'low', [])).toEqual({
        ok: false,
      });
      expect(allocateFusionCalls(valid, [], 'low', [[]])).toEqual({ ok: false });
      expect(allocateFusionCalls(valid, [], 'low', [['clean-code', 'clean-code']])).toEqual({
        ok: false,
      });
      expect(allocateFusionCalls(valid, [], 'low', [['clean-code'], ['clean-code']])).toEqual({
        ok: false,
      });
      expect(allocateFusionCalls(valid, [], 'low', [['test-pilot']])).toEqual({ ok: false });
    });
  });
});
