import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import { validateFusionIsolation } from '../src/fusion-isolation.js';

const group = ['clean-code', 'test-pilot'];
const protectedKeys = ['data-guard', 'threat-sentinel', 'trust-keeper'];
const keys = (length: number, prefix = 'agent') =>
  Array.from({ length }, (_, index) => `${prefix}-${index}`);

describe('strict offline fusion isolation', () => {
  it('pins the protected identities to catalog numbers 09, 10 and 11', () => {
    expect(
      AGENT_CATALOG.filter((agent) => [9, 10, 11].includes(agent.number)).map((agent) => agent.key),
    ).toEqual(protectedKeys);
  });

  it.each([
    [group, []],
    [group, ['data-guard', 'threat-sentinel', 'trust-keeper', 'custom-mandatory']],
    [keys(30), keys(64, 'required')],
    [['aa', 'a'.repeat(64)], []],
    [['09', 'dataguard', 'data--guard', 'data-guard-'], []],
  ])('accepts explicit disjoint canonical arrays: %j / %j', (candidate, mandatory) => {
    expect(validateFusionIsolation(candidate, mandatory)).toEqual({
      allowed: true,
      members: candidate,
    });
  });

  it.each(
    protectedKeys.flatMap((key) =>
      Array.from({ length: 30 }, (_, position) => ({ key, position })),
    ),
  )('rejects protected $key at candidate position $position', ({ key, position }) => {
    const candidate = keys(30);
    candidate[position] = key;
    expect(validateFusionIsolation(candidate, [])).toEqual({
      allowed: false,
      reason: 'protected-agent',
    });
    expect(validateFusionIsolation(candidate, [key])).toEqual({
      allowed: false,
      reason: 'protected-agent',
    });
  });

  it.each(protectedKeys)('rejects protected %s in either minimal-group position', (key) => {
    for (const candidate of [
      [key, group[0]],
      [group[0], key],
    ]) {
      expect(validateFusionIsolation(candidate, [])).toEqual({
        allowed: false,
        reason: 'protected-agent',
      });
    }
  });

  it.each(Array.from({ length: 64 }, (_, position) => position))(
    'checks caller-mandatory entry %i, including all candidate positions',
    (position) => {
      const mandatory = keys(64, 'required');
      const candidate = keys(30);
      candidate[position % 30] = mandatory[position]!;
      expect(validateFusionIsolation(candidate, mandatory)).toEqual({
        allowed: false,
        reason: 'mandatory-agent',
      });
    },
  );

  it.each([
    'DataGuard',
    'THREAT-SENTINEL',
    'trustKeeper',
    'data_guard',
    '09/data-guard',
    ' data-guard',
    'data-guard ',
    'threat-sentinel\n',
    'trust-keeper\r\n',
    'trust-keeper\u2028',
    'threat\tsentinel',
    'trust-keeper\0',
    'dаta-guard', // Cyrillic a, not ASCII.
    'éé',
    '',
    'a',
    '-agent',
    'a'.repeat(65),
  ])('rejects malformed keys without alias, case or whitespace normalization: %j', (key) => {
    expect(validateFusionIsolation([key, 'test-pilot'], [])).toEqual({
      allowed: false,
      reason: 'invalid-candidate',
    });
    expect(validateFusionIsolation(group, [key])).toEqual({
      allowed: false,
      reason: 'invalid-mandatory',
    });
  });

  it.each([
    { label: 'undefined', value: undefined },
    { label: 'null', value: null },
    { label: 'boolean', value: false },
    { label: 'number', value: 9 },
    { label: 'bigint', value: 1n },
    { label: 'symbol', value: Symbol('key') },
    { label: 'object', value: {} },
    { label: 'array', value: [] },
    { label: 'boxed string', value: new String('clean-code') },
  ])('rejects nonstring entries without coercion: $label', ({ value }) => {
    expect(validateFusionIsolation(['test-pilot', value], [])).toEqual({
      allowed: false,
      reason: 'invalid-candidate',
    });
    expect(validateFusionIsolation(group, [value])).toEqual({
      allowed: false,
      reason: 'invalid-mandatory',
    });
  });

  it.each([undefined, null, false, 2, 'clean-code,test-pilot', {}, new Set(group), { ...group }])(
    'rejects non-array inputs: %j',
    (value) => {
      expect(validateFusionIsolation(value, [])).toEqual({
        allowed: false,
        reason: 'invalid-candidate',
      });
      expect(validateFusionIsolation(group, value)).toEqual({
        allowed: false,
        reason: 'invalid-mandatory',
      });
    },
  );

  it('requires both arguments at runtime, including the mandatory list', () => {
    const call = validateFusionIsolation as (...args: unknown[]) => unknown;
    expect(call()).toEqual({ allowed: false, reason: 'invalid-candidate' });
    expect(call(group)).toEqual({ allowed: false, reason: 'invalid-mandatory' });
  });

  it.each([[], ['clean-code'], keys(31), ['clean-code', 'clean-code'], new Array(2)])(
    'rejects undersized, oversized, duplicate or sparse candidates: %j',
    (candidate) => {
      expect(validateFusionIsolation(candidate, [])).toEqual({
        allowed: false,
        reason: 'invalid-candidate',
      });
    },
  );

  it.each([keys(65), ['clean-code', 'clean-code'], new Array(1)])(
    'rejects oversized, duplicate or sparse mandatory lists: %j',
    (mandatory) => {
      expect(validateFusionIsolation(group, mandatory)).toEqual({
        allowed: false,
        reason: 'invalid-mandatory',
      });
    },
  );

  it('rejects inherited array entries and accessors without invoking them', () => {
    const inherited = new Array(2);
    Object.setPrototypeOf(inherited, { 0: 'clean-code', 1: 'test-pilot' });
    let reads = 0;
    const accessor = Object.defineProperty([...group], '1', {
      get() {
        reads++;
        return 'test-pilot';
      },
    });
    for (const candidate of [inherited, accessor]) {
      expect(validateFusionIsolation(candidate, [])).toEqual({
        allowed: false,
        reason: 'invalid-candidate',
      });
      expect(validateFusionIsolation(group, candidate)).toEqual({
        allowed: false,
        reason: 'invalid-mandatory',
      });
    }
    expect(reads).toBe(0);
  });

  it('rejects ordinary, throwing and revoked proxies without invoking any traps', () => {
    const ordinary = new Proxy([...group], {});
    const revoked = Proxy.revocable([...group], {});
    revoked.revoke();
    let traps = 0;
    const throwing = new Proxy([...group], {
      get() {
        traps++;
        throw new Error('untrusted get content');
      },
      getOwnPropertyDescriptor() {
        traps++;
        throw new Error('untrusted diagnostic content');
      },
      getPrototypeOf() {
        traps++;
        throw new Error('untrusted prototype content');
      },
      ownKeys() {
        traps++;
        throw new Error('untrusted keys content');
      },
    });
    for (const value of [ordinary, throwing, revoked.proxy]) {
      expect(validateFusionIsolation(value, [])).toEqual({
        allowed: false,
        reason: 'invalid-candidate',
      });
      expect(validateFusionIsolation(group, value)).toEqual({
        allowed: false,
        reason: 'invalid-mandatory',
      });
    }
    expect(traps).toBe(0);
  });

  it('validates complete lists before checking exclusions or returning permission', () => {
    expect(validateFusionIsolation(['data-guard', 'test-pilot', null], [])).toEqual({
      allowed: false,
      reason: 'invalid-candidate',
    });
    for (const mandatory of [['clean-code', null], ['data-guard', 'data-guard'], new Array(1)]) {
      expect(validateFusionIsolation(['data-guard', 'clean-code'], mandatory)).toEqual({
        allowed: false,
        reason: 'invalid-mandatory',
      });
    }
    expect(validateFusionIsolation(group, ['unrelated', null])).toEqual({
      allowed: false,
      reason: 'invalid-mandatory',
    });
  });

  it('uses own snapshots without invoking custom iterators or coercion hooks', () => {
    const candidate = [...group];
    candidate[Symbol.iterator] = () => {
      throw new Error('do not iterate caller input');
    };
    const coercible = {
      toString() {
        throw new Error('do not coerce caller input');
      },
    };
    expect(validateFusionIsolation(candidate, [])).toEqual({ allowed: true, members: group });
    expect(validateFusionIsolation([coercible, 'test-pilot'], [])).toEqual({
      allowed: false,
      reason: 'invalid-candidate',
    });
    expect(validateFusionIsolation(group, [coercible])).toEqual({
      allowed: false,
      reason: 'invalid-mandatory',
    });
  });

  it('preserves order, detaches membership and freezes successful results', () => {
    const candidate = ['test-pilot', 'clean-code'];
    const mandatory = ['arch-guard'];
    const result = validateFusionIsolation(candidate, mandatory);
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error('expected isolated group');
    expect(result.members).not.toBe(candidate);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.members)).toBe(true);
    expect(Object.isFrozen(candidate)).toBe(false);
    expect(Object.isFrozen(mandatory)).toBe(false);
    candidate[0] = 'data-guard';
    mandatory.push('clean-code');
    expect(result.members).toEqual(['test-pilot', 'clean-code']);
    expect(() => (result.members as string[]).push('data-guard')).toThrow(TypeError);
    expect(validateFusionIsolation(Object.freeze([...group]), Object.freeze([]))).toEqual({
      allowed: true,
      members: group,
    });
  });

  it.each([
    { candidate: null, mandatory: [], reason: 'invalid-candidate' },
    { candidate: group, mandatory: null, reason: 'invalid-mandatory' },
    { candidate: ['data-guard', 'test-pilot'], mandatory: [], reason: 'protected-agent' },
    { candidate: group, mandatory: ['clean-code'], reason: 'mandatory-agent' },
  ])(
    'returns a fixed frozen nonreflecting rejection for $reason',
    ({ candidate, mandatory, reason }) => {
      const result = validateFusionIsolation(candidate, mandatory);
      expect(result).toEqual({ allowed: false, reason });
      expect(Object.isFrozen(result)).toBe(true);
      expect(validateFusionIsolation(candidate, mandatory)).toBe(result);
      expect(Object.keys(result)).toEqual(['allowed', 'reason']);
    },
  );
});
