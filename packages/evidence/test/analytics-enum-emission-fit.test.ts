import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import { compareAnalyticsEnumEmissionFit } from '../src/analytics-enum-emission-fit.js';
import type { AnalyticsEnumEmissionObservation } from '../src/analytics-enum-emission-fit.js';

const schema = (
  ...events: { name: string; properties: { name: string; type: string; required: boolean }[] }[]
): AnalyticsEventInventory => ({ complete: true, events });
const event = (name: string, type: string) => ({
  name,
  properties: [{ name: 'state', type, required: false }],
});
const observation = (
  identity: string,
  event: string,
  value: string | null,
  path = 'src/a.ts',
  line = 3,
  kind: 'literal' | 'dynamic' | 'absent' = value === null ? 'dynamic' : 'literal',
): AnalyticsEnumEmissionObservation => ({
  identity,
  event,
  property: 'state',
  kind,
  ...(kind === 'literal' ? { value: value ?? '' } : {}),
  path,
  line,
});
const compare = (
  before: AnalyticsEventInventory,
  after: AnalyticsEventInventory,
  base: Parameters<typeof compareAnalyticsEnumEmissionFit>[0]['base'],
  head: Parameters<typeof compareAnalyticsEnumEmissionFit>[0]['head'],
) => compareAnalyticsEnumEmissionFit({ before, after, base, head });
const values = '"ready" | "done"';

describe('analytics enum emission fit', () => {
  it('reports a new literal mismatch against an unchanged enum and returns head location', () => {
    const inv = schema(event('job', values));
    const result = compare(
      inv,
      inv,
      { complete: true, emissions: [observation('call-1', 'job', 'ready')] },
      { complete: true, emissions: [observation('call-1', 'job', 'stalled', 'src/job.ts', 18)] },
    );
    expect(result.findings).toEqual([
      {
        code: 'incompatible-literal',
        event: 'job',
        property: 'state',
        identity: 'call-1',
        value: 'stalled',
        path: 'src/job.ts',
        line: 18,
        allowedValues: ['done', 'ready'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.status).toBe('complete');
  });

  it('scopes shared property names by event, ignores retained bad values, and accepts allowed additions', () => {
    const before = schema(event('alpha', values), event('beta', values));
    const after = schema(event('alpha', '"ready"'), event('beta', '"ready" | "done" | "queued"'));
    const base = {
      complete: true,
      emissions: [observation('same', 'alpha', 'bad'), observation('same', 'beta', 'done')],
    };
    const head = {
      complete: true,
      emissions: [observation('same', 'alpha', 'bad'), observation('same', 'beta', 'queued')],
    };
    expect(compare(before, after, base, head).findings).toEqual([]);
  });

  it('reports a moved emission at the new head location and treats unknown expressions as uncertain', () => {
    const inv = schema(event('job', values));
    const result = compare(
      inv,
      inv,
      { complete: true, emissions: [observation('moved', 'job', 'ready', 'src/old.ts', 2)] },
      {
        complete: true,
        emissions: [
          observation('moved', 'job', 'stuck', 'src/new.ts', 9),
          observation('unknown', 'job', null, 'src/dynamic.ts', 4, 'dynamic'),
        ],
      },
    );
    expect(result.findings.map(({ identity, path, line }) => [identity, path, line])).toEqual([
      ['moved', 'src/new.ts', 9],
    ]);
    expect(result.uncertainties.map(({ reason }) => reason)).toEqual([
      'absent-observation',
      'dynamic-value',
    ]);
  });

  it('does not produce mismatches from absent observations or incomplete inventories', () => {
    const before = schema(event('job', values));
    const after: AnalyticsEventInventory = { complete: false, events: [event('job', '"ready"')] };
    const result = compare(
      before,
      after,
      { complete: true, emissions: [observation('site', 'job', 'ready')] },
      { complete: true, emissions: [observation('site', 'job', null, 'src/a.ts', 3, 'absent')] },
    );
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('inconclusive');
    expect(result.uncertainties.map(({ reason }) => reason)).toContain('absent-observation');
    expect(result.uncertainties.map(({ reason }) => reason)).toContain('incomplete-inventory');
  });

  it.each(['dynamic', 'absent'] as const)(
    'treats a %s base value as uncertain when the head literal is incompatible',
    (kind) => {
      const inv = schema(event('job', values));
      for (const complete of [true, false]) {
        const result = compare(
          inv,
          inv,
          { complete, emissions: [observation('site', 'job', null, 'src/old.ts', 2, kind)] },
          { complete: true, emissions: [observation('site', 'job', 'stalled', 'src/new.ts', 9)] },
        );
        expect(result.findings).toEqual([]);
        expect(result.status).toBe('inconclusive');
        expect(result.uncertainties).toContainEqual({
          reason: kind === 'dynamic' ? 'dynamic-value' : 'absent-observation',
          event: 'job',
          property: 'state',
          identity: 'site',
          path: 'src/old.ts',
          line: 2,
          evidenceLevel: 'model_inferred',
        });
      }
    },
  );

  it('sorts output and rejects conflicting stable identities', () => {
    const inv = schema(event('job', values));
    const base = { complete: true, emissions: [] };
    const head = {
      complete: true,
      emissions: [observation('z', 'job', 'bad'), observation('a', 'job', 'bad')],
    };
    expect(compare(inv, inv, base, head).findings.map(({ identity }) => identity)).toEqual([
      'a',
      'z',
    ]);
    expect(() =>
      compare(inv, inv, base, {
        complete: true,
        emissions: [observation('x', 'job', 'bad'), observation('x', 'job', 'done')],
      }),
    ).toThrow('conflicting emission identity');
  });
});
