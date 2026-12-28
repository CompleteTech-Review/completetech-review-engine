import { describe, expect, it } from 'vitest';
import { allocateFusionCalls } from '../src/fusion-call-allocation.js';

const agent = (key: string, eligible = true) => ({
  key,
  fusion: { eligible, attribution: 'per-agent' as const },
});
const selected = [
  agent('clean-code'),
  agent('data-guard'),
  agent('doc-smith'),
  agent('threat-sentinel'),
  agent('test-pilot'),
  agent('trust-keeper'),
  agent('ship-ready'),
  agent('api-shield', false),
];
const allocate = (risk: unknown = 'low', mandatory: string[] = ['test-pilot']) =>
  allocateFusionCalls(selected, mandatory, risk, [selected.map(({ key }) => key)]);

describe('offline fusion call allocation', () => {
  it('filters mixed compatible groups and dedicates protected, mandatory, ineligible and ShipReady agents', () => {
    expect(allocate()).toEqual({
      ok: true,
      calls: [
        { kind: 'fusion', members: ['clean-code', 'doc-smith'] },
        { kind: 'dedicated', members: ['data-guard'] },
        { kind: 'dedicated', members: ['threat-sentinel'] },
        { kind: 'dedicated', members: ['test-pilot'] },
        { kind: 'dedicated', members: ['trust-keeper'] },
        { kind: 'dedicated', members: ['ship-ready'] },
        { kind: 'dedicated', members: ['api-shield'] },
      ],
    });
  });
  it('keeps everything dedicated for unknown or non-low risk', () => {
    for (const risk of [undefined, null, 'unknown', 'high', 'LOW']) {
      const result = allocateFusionCalls(selected, [], risk, [selected.map(({ key }) => key)]);
      expect(result).toEqual({
        ok: true,
        calls: selected.map(({ key }) => ({ kind: 'dedicated', members: [key] })),
      });
    }
  });
  it('retains singleton candidates and does not infer compatibility', () => {
    expect(allocateFusionCalls(selected.slice(0, 3), [], 'low', [['clean-code']])).toEqual({
      ok: true,
      calls: selected.slice(0, 3).map(({ key }) => ({ kind: 'dedicated', members: [key] })),
    });
  });
  it('uses selected order for calls and group members, regardless of candidate order', () => {
    const agents = [
      agent('clean-code'),
      agent('doc-smith'),
      agent('test-pilot'),
      agent('api-shield'),
    ];
    expect(
      allocateFusionCalls(agents, [], 'low', [
        ['api-shield', 'doc-smith'],
        ['test-pilot', 'clean-code'],
      ]),
    ).toEqual({
      ok: true,
      calls: [
        { kind: 'fusion', members: ['clean-code', 'test-pilot'] },
        { kind: 'fusion', members: ['doc-smith', 'api-shield'] },
      ],
    });
  });
  it('ignores extra fusion identities instead of injecting, fusing or duplicating agents', () => {
    for (const extraKey of ['arch-guard', 'api-shield', 'doc-smith']) {
      const agents = [
        { key: 'clean-code', fusion: { ...agent('clean-code').fusion, key: extraKey } },
        agent('test-pilot'),
        agent('api-shield', false),
        agent('doc-smith'),
        agent('arch-guard'),
      ];
      // In the first case the extra identity is not selected at all.
      const selection = extraKey === 'arch-guard' ? agents.slice(0, 4) : agents;
      expect(
        allocateFusionCalls(selection, [], 'low', [
          ['clean-code', 'test-pilot', 'api-shield'],
          selection.slice(3).map(({ key }) => key),
        ]),
      ).toEqual({
        ok: true,
        calls: [
          { kind: 'fusion', members: ['clean-code', 'test-pilot'] },
          { kind: 'dedicated', members: ['api-shield'] },
          ...(selection.length === 4
            ? [{ kind: 'dedicated', members: ['doc-smith'] }]
            : [{ kind: 'fusion', members: ['doc-smith', 'arch-guard'] }]),
        ],
      });
    }
  });
  it('rejects duplicate identities, missing mandatory entries and ambiguous candidate groups', () => {
    expect(allocateFusionCalls([selected[0]!, selected[0]!], [], 'low', [])).toEqual({ ok: false });
    expect(allocateFusionCalls(selected, ['clean-code', 'clean-code'], 'low', [])).toEqual({
      ok: false,
    });
    expect(allocateFusionCalls(selected, ['arch-guard'], 'low', [])).toEqual({ ok: false });
    expect(allocateFusionCalls(selected, [], 'low', [['clean-code', 'clean-code']])).toEqual({
      ok: false,
    });
    expect(allocateFusionCalls(selected, [], 'low', [['clean-code'], ['clean-code']])).toEqual({
      ok: false,
    });
    expect(allocateFusionCalls(selected, [], 'low', [['arch-guard']])).toEqual({ ok: false });
  });
});
