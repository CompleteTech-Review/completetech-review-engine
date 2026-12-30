import { describe, expect, it } from 'vitest';
import {
  compareRecordingRuleLabelLoss,
  type RecordingRuleInventory,
  type RecordingRuleInventoryEntry,
} from '../src/recording-rule-label-loss.js';

const recording = (
  overrides: Partial<Extract<RecordingRuleInventoryEntry, { kind: 'recording' }>> = {},
): Extract<RecordingRuleInventoryEntry, { kind: 'recording' }> => ({
  ruleset: 'production',
  group: 'api',
  kind: 'recording',
  name: 'http_requests:rate5m',
  file: 'rules/api.yml',
  line: 12,
  labels: { env: 'prod', team: 'platform' },
  ...overrides,
});

const alert = (
  overrides: Partial<Extract<RecordingRuleInventoryEntry, { kind: 'alert' }>> = {},
): Extract<RecordingRuleInventoryEntry, { kind: 'alert' }> => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'http_requests:rate5m',
  file: 'rules/alerts.yml',
  line: 30,
  ...overrides,
});

const complete = (rules: readonly RecordingRuleInventoryEntry[]): RecordingRuleInventory => ({
  status: 'complete',
  rules,
});

const compare = (
  base: readonly RecordingRuleInventoryEntry[],
  head: readonly RecordingRuleInventoryEntry[],
) => compareRecordingRuleLabelLoss({ base: complete(base), head: complete(head) });

describe('offline Prometheus recording rule label loss comparison', () => {
  it('treats unchanged label maps with reordered keys and moved files as clean', () => {
    const result = compare(
      [recording({ labels: { env: 'prod', team: 'platform' } })],
      [
        recording({
          file: 'rules/api-moved.yml',
          line: 44,
          labels: { team: 'platform', env: 'prod' },
        }),
      ],
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [],
    });
  });

  it('reports removed and changed explicit label keys with locations while omitting raw values', () => {
    const result = compare(
      [
        recording({
          file: 'rules/base-api.yml',
          line: 14,
          labels: {
            env: 'secret-base-env',
            team: 'secret-base-team',
            service: 'checkout',
          },
        }),
      ],
      [
        recording({
          file: 'rules/head-api.yml',
          line: 27,
          labels: {
            env: 'secret-head-env',
            service: 'checkout',
            region: 'eu-west-1',
          },
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          ruleset: 'production',
          group: 'api',
          record: 'http_requests:rate5m',
          key: 'env',
          changeKind: 'changed',
          baseLocation: { file: 'rules/base-api.yml', line: 14 },
          headLocation: { file: 'rules/head-api.yml', line: 27 },
          evidenceLevel: 'static_tool',
        },
        {
          ruleset: 'production',
          group: 'api',
          record: 'http_requests:rate5m',
          key: 'team',
          changeKind: 'removed',
          baseLocation: { file: 'rules/base-api.yml', line: 14 },
          headLocation: { file: 'rules/head-api.yml', line: 27 },
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-base-env');
    expect(serialized).not.toContain('secret-head-env');
    expect(serialized).not.toContain('secret-base-team');
    expect(serialized).not.toContain('checkout');
    expect(serialized).not.toContain('eu-west-1');
  });

  it('ignores removed or newly added recording rules and only compares retained ones', () => {
    const result = compare(
      [recording({ name: 'removed_rule', labels: { env: 'prod' } })],
      [recording({ name: 'added_rule', labels: { env: 'staging' } })],
    );
    expect(result).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('keeps recording rules distinct across groups and rulesets even when names match', () => {
    const base = [
      recording({ group: 'api', labels: { env: 'prod', owner: 'api-team' } }),
      recording({ group: 'worker', labels: { env: 'prod', owner: 'worker-team' } }),
      recording({ ruleset: 'staging', group: 'api', labels: { env: 'stage' } }),
    ];
    const head = [
      recording({ group: 'api', labels: { env: 'prod', owner: 'api-team' } }),
      recording({ group: 'worker', labels: { env: 'prod' } }),
      recording({ ruleset: 'staging', group: 'api', labels: { env: 'canary' } }),
    ];
    const result = compare(base, head);
    expect(result.status).toBe('compared');
    if (result.status === 'compared') {
      expect(result.diagnostics).toEqual([
        {
          ruleset: 'production',
          group: 'worker',
          record: 'http_requests:rate5m',
          key: 'owner',
          changeKind: 'removed',
          baseLocation: { file: 'rules/api.yml', line: 12 },
          headLocation: { file: 'rules/api.yml', line: 12 },
          evidenceLevel: 'static_tool',
        },
        {
          ruleset: 'staging',
          group: 'api',
          record: 'http_requests:rate5m',
          key: 'env',
          changeKind: 'changed',
          baseLocation: { file: 'rules/api.yml', line: 12 },
          headLocation: { file: 'rules/api.yml', line: 12 },
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });

  it('keeps alert rules with the same ruleset, group and name separate from recording rules', () => {
    const base = [
      recording({ labels: { env: 'prod' } }),
      alert(),
      alert({ file: 'rules/alerts-extra.yml', line: 45 }),
    ];
    const head = [
      recording({ labels: { env: 'prod' } }),
      alert({ file: 'rules/alerts-moved.yml', line: 9 }),
    ];
    expect(compare(base, head)).toMatchObject({ status: 'compared', diagnostics: [] });

    const onlyAlertInHead = compare([recording({ labels: { env: 'prod' } })], [alert()]);
    expect(onlyAlertInHead).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('returns incomplete when either inventory is omitted or parsing failed', () => {
    const empty = complete([]);
    expect(compareRecordingRuleLabelLoss({ base: { status: 'omitted' }, head: empty })).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      diagnostics: [],
    });
    expect(
      compareRecordingRuleLabelLoss({ base: empty, head: { status: 'parse_failed' } }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['head'],
      diagnostics: [],
    });
    expect(
      compareRecordingRuleLabelLoss({
        base: { status: 'parse_failed' },
        head: { status: 'omitted' },
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
      diagnostics: [],
    });
  });

  it('rejects duplicate recording rule identities and malformed normalized inputs', () => {
    const a = recording();
    const aOtherLocation = recording({ file: 'rules/api-duplicate.yml', line: 50 });

    expect(() => compare([a, aOtherLocation], [a])).toThrow('invalid normalized input');
    expect(() => compare([a], [a, aOtherLocation])).toThrow('invalid normalized input');
    expect(() => compare([a, a], [a])).toThrow('invalid normalized input');
    expect(() => compare([recording({ file: '../escape.yml' })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([recording({ line: 0 })], [])).toThrow('invalid normalized input');
    expect(() => compare([recording({ labels: { 'bad-key': 'v' } })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([recording({ labels: { env: 123 as unknown as string } })], [])).toThrow(
      'invalid normalized input',
    );
  });

  it('produces deterministic diagnostics regardless of input rule ordering', () => {
    const a = recording({ group: 'api', name: 'r1', labels: { b: '1', a: '2' } });
    const b = recording({ group: 'worker', name: 'r2', labels: { z: '9' } });
    const aHead = recording({ group: 'api', name: 'r1', labels: { a: 'changed' } });
    const bHead = recording({ group: 'worker', name: 'r2', labels: {} });
    expect(compare([a, b], [aHead, bHead])).toEqual(compare([b, a], [bHead, aHead]));
  });
});
