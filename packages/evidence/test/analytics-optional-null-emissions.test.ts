import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  compareAnalyticsOptionalNullEmissions,
  type AnalyticsOptionalNullEmissionObservation,
} from '../src/analytics-optional-null-emissions.js';

const schema = (
  type: string,
  required = false,
  eventName = 'purchase.v1',
): AnalyticsEventInventory => ({
  complete: true,
  events: [{ name: eventName, properties: [{ name: 'campaign', type, required }] }],
});

const observation = (
  identity: string,
  event: string,
  kind: AnalyticsOptionalNullEmissionObservation['kind'],
  path = `src/${identity}.ts`,
  line = 4,
): AnalyticsOptionalNullEmissionObservation => ({
  identity,
  event,
  property: 'campaign',
  kind,
  path,
  line,
});

const compare = (
  before: AnalyticsEventInventory,
  after: AnalyticsEventInventory,
  base: AnalyticsOptionalNullEmissionObservation[],
  head: AnalyticsOptionalNullEmissionObservation[],
) =>
  compareAnalyticsOptionalNullEmissions({
    before,
    after,
    base: { complete: true, emissions: base },
    head: { complete: true, emissions: head },
  });

describe('analytics optional null emissions', () => {
  it('reports explicit null at its call site when an optional property becomes non-nullable', () => {
    const result = compare(
      schema('string | null'),
      schema('string'),
      [observation('caller', 'purchase.v1', 'null')],
      [observation('caller', 'purchase.v1', 'null', 'src/checkout.ts', 19)],
    );
    expect(result.findings).toEqual([
      {
        code: 'explicit-null-for-non-nullable-property',
        identity: 'caller',
        event: 'purchase.v1',
        property: 'campaign',
        path: 'src/checkout.ts',
        line: 19,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.status).toBe('complete');
  });

  it('distinguishes an omitted optional property from present null', () => {
    const result = compare(
      schema('string | null'),
      schema('string'),
      [observation('caller', 'purchase.v1', 'null')],
      [observation('caller', 'purchase.v1', 'absent')],
    );
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('does not flag a nullable required property', () => {
    const result = compare(
      schema('string | null', true),
      schema('string | null', true),
      [observation('caller', 'purchase.v1', 'null')],
      [observation('caller', 'purchase.v1', 'null')],
    );
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('does not report a null emission repaired alongside the schema change', () => {
    const result = compare(
      schema('string | null'),
      schema('string'),
      [observation('caller', 'purchase.v1', 'null')],
      [observation('caller', 'purchase.v1', 'value')],
    );
    expect(result.findings).toEqual([]);
  });

  it('attributes separate callers and keeps event versions separate', () => {
    const before: AnalyticsEventInventory = {
      complete: true,
      events: [
        {
          name: 'purchase.v1',
          properties: [{ name: 'campaign', type: 'string | null', required: false }],
        },
        {
          name: 'purchase.v2',
          properties: [{ name: 'campaign', type: 'string', required: false }],
        },
      ],
    };
    const after: AnalyticsEventInventory = {
      complete: true,
      events: [
        {
          name: 'purchase.v1',
          properties: [{ name: 'campaign', type: 'string', required: false }],
        },
        {
          name: 'purchase.v2',
          properties: [{ name: 'campaign', type: 'string | null', required: false }],
        },
      ],
    };
    const result = compare(
      before,
      after,
      [observation('a', 'purchase.v1', 'value'), observation('b', 'purchase.v1', 'value')],
      [
        observation('a', 'purchase.v1', 'null', 'src/a.ts', 7),
        observation('b', 'purchase.v1', 'value', 'src/b.ts', 8),
        observation('v2', 'purchase.v2', 'null'),
      ],
    );
    expect(result.findings.map(({ identity, event, path }) => [identity, event, path])).toEqual([
      ['a', 'purchase.v1', 'src/a.ts'],
    ]);
  });

  it('keeps preexisting null mismatches out of new findings', () => {
    const result = compare(
      schema('string'),
      schema('string'),
      [observation('caller', 'purchase.v1', 'null')],
      [observation('caller', 'purchase.v1', 'null')],
    );
    expect(result.findings).toEqual([]);
  });

  it('deduplicates identical observations and rejects conflicting identities', () => {
    const inv = schema('string | null');
    const duplicate = observation('caller', 'purchase.v1', 'value');
    expect(
      compare(inv, schema('string'), [duplicate], [duplicate, duplicate]).findings,
    ).toHaveLength(0);
    expect(() =>
      compare(
        inv,
        schema('string'),
        [duplicate],
        [
          observation('caller', 'purchase.v1', 'null'),
          observation('caller', 'purchase.v1', 'value'),
        ],
      ),
    ).toThrow('conflicting emission identity');
  });

  it('keeps unknown expressions and incomplete inputs inconclusive', () => {
    const result = compare(
      schema('string | null'),
      schema('string'),
      [observation('caller', 'purchase.v1', 'value')],
      [observation('caller', 'purchase.v1', 'dynamic')],
    );
    expect(result.findings).toEqual([]);
    expect(result.uncertainties.map(({ reason }) => reason)).toContain('dynamic-value');
    expect(result.status).toBe('inconclusive');
  });
});
