import { describe, expect, it } from 'vitest';
import { compareAlertExpressionDependencies } from '../src/alert-expression-dependencies.js';

type Rule = {
  evaluationScope: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  file: string;
  line: number;
  references?: readonly Reference[];
  series?: string;
};
type Reference =
  | { kind: 'recording'; series: string }
  | { kind: 'external'; series: string }
  | { kind: 'unresolved'; selector: string }
  | { kind: 'ambiguous'; series: string };
const alert = (overrides: Partial<Rule> = {}): Rule => ({
  evaluationScope: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/api.yml',
  line: 12,
  references: [{ kind: 'recording', series: 'service:request_rate:rate5m' }],
  ...overrides,
});
const recording = (overrides: Partial<Rule> = {}): Rule => ({
  evaluationScope: 'production',
  group: 'api-recordings',
  kind: 'recording',
  name: 'ServiceRequestRate',
  series: 'service:request_rate:rate5m',
  file: 'rules/recordings.yml',
  line: 4,
  ...overrides,
});
const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (base: readonly Rule[], head: readonly Rule[]) =>
  compareAlertExpressionDependencies({ base: complete(base), head: complete(head) });

describe('offline alert expression recording-rule dependencies', () => {
  it('reports an absent uniquely produced series for a retained alert, including both locations', () => {
    expect(
      compare([alert(), recording()], [alert({ file: 'rules/current-api.yml', line: 20 })]),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      missing: [
        {
          evaluationScope: 'production',
          alert: 'HighLatency',
          alertLocations: [{ file: 'rules/api.yml', line: 12 }],
          series: 'service:request_rate:rate5m',
          formerProducerLocations: [{ file: 'rules/recordings.yml', line: 4 }],
        },
      ],
    });
  });

  it('accepts a replacement producer in another group in the same evaluation scope', () => {
    expect(
      compare(
        [alert(), recording()],
        [alert(), recording({ group: 'new-recordings', name: 'Renamed', file: 'rules/new.yml' })],
      ).missing,
    ).toEqual([]);
  });

  it('does not report a lost dependency when the alert itself disappears', () => {
    expect(compare([alert(), recording()], []).missing).toEqual([]);
  });

  it('does not report a series the retained alert no longer references', () => {
    expect(
      compare(
        [alert(), recording()],
        [alert({ references: [{ kind: 'external', series: 'http_requests_total' }] })],
      ).missing,
    ).toEqual([]);
  });

  it('ignores external metrics and unresolved references', () => {
    expect(
      compare(
        [
          alert({ references: [{ kind: 'external', series: 'http_requests_total' }] }),
          alert({
            name: 'UnknownSelector',
            references: [{ kind: 'unresolved', selector: 'job=~".*"' }],
          }),
        ],
        [alert({ references: [{ kind: 'external', series: 'http_requests_total' }] })],
      ).missing,
    ).toEqual([]);
  });

  it('suppresses ambiguous producers on either side', () => {
    expect(
      compare(
        [alert(), recording(), recording({ group: 'other', file: 'rules/other.yml' })],
        [alert()],
      ).missing,
    ).toEqual([]);
    expect(
      compare(
        [alert(), recording()],
        [alert(), recording({ group: 'one' }), recording({ group: 'two', file: 'rules/two.yml' })],
      ).missing,
    ).toEqual([]);
  });

  it('suppresses a series explicitly marked ambiguous by the caller', () => {
    expect(
      compare(
        [
          alert({ references: [{ kind: 'ambiguous', series: 'service:request_rate:rate5m' }] }),
          recording(),
        ],
        [alert({ references: [{ kind: 'ambiguous', series: 'service:request_rate:rate5m' }] })],
      ).missing,
    ).toEqual([]);
  });

  it('returns no claims when either inventory is incomplete', () => {
    expect(
      compareAlertExpressionDependencies({
        base: complete([alert(), recording()]),
        head: { status: 'parse_failed' },
      }),
    ).toMatchObject({ status: 'incomplete', missing: [] });
  });

  it('sorts output independent of inventory order and rejects malformed input', () => {
    const second = alert({ name: 'QueueStalled', group: 'worker', file: 'rules/worker.yml' });
    expect(compare([alert(), second, recording()], []).missing).toEqual(
      compare([recording(), second, alert()], []).missing,
    );
    expect(() => compare([alert(), alert()], [])).toThrow('invalid normalized input');
  });
});
