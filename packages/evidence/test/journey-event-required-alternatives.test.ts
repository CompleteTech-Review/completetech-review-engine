import { describe, expect, it } from 'vitest';
import type { AnalyticsEventEmission } from '../src/analytics-event-emissions.js';
import {
  compareJourneyEventRequiredAlternatives,
  type JourneyEventRequiredAlternativesSnapshot,
} from '../src/journey-event-required-alternatives.js';

const group = { event: 'signup', name: 'identity', properties: ['email', 'user_id'] };
const schema = (complete = true) => ({
  complete,
  events: [
    {
      name: 'signup',
      properties: [
        { name: 'email', type: 'string', required: false },
        { name: 'user_id', type: 'string', required: false },
        { name: 'source', type: 'string', required: false },
        { name: 'phone', type: 'string', required: false },
      ],
    },
  ],
});
const emit = (
  path: string,
  line: number,
  properties: string[],
  dynamic = false,
): AnalyticsEventEmission => ({
  event: 'signup',
  path,
  line,
  properties: properties.map((name) => ({ name, type: 'string' })),
  hasDynamicProperties: dynamic,
});
const snapshot = (
  emissions: readonly AnalyticsEventEmission[],
  groups = [group],
  complete = true,
): JourneyEventRequiredAlternativesSnapshot => ({
  schemaRevision: 'rev-1',
  schema: schema(complete),
  groups,
  emissions,
});
const compare = (
  before: JourneyEventRequiredAlternativesSnapshot,
  after: JourneyEventRequiredAlternativesSnapshot,
) => compareJourneyEventRequiredAlternatives({ before, after });

describe('journey event required alternatives', () => {
  it('reports newly missing and multiple members separately, with identifiers only', () => {
    const before = snapshot([emit('src/a.ts', 10, ['email']), emit('src/b.ts', 20, ['user_id'])]);
    const after = snapshot([emit('src/a.ts', 10, []), emit('src/b.ts', 20, ['email', 'user_id'])]);
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'multiple-present',
        event: 'signup',
        group: 'identity',
        properties: ['email', 'user_id'],
        path: 'src/b.ts',
        line: 20,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'none-present',
        event: 'signup',
        group: 'identity',
        properties: ['email', 'user_id'],
        path: 'src/a.ts',
        line: 10,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a corrected call or confuse two callers', () => {
    const before = snapshot([emit('src/a.ts', 10, ['email']), emit('src/b.ts', 20, ['user_id'])]);
    const after = snapshot([emit('src/a.ts', 10, ['user_id']), emit('src/b.ts', 20, ['email'])]);
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('checks independent groups separately', () => {
    const contact = { event: 'signup', name: 'contact', properties: ['phone', 'source'] };
    const before = snapshot([emit('src/a.ts', 10, ['email', 'phone'])], [group, contact]);
    const after = snapshot([emit('src/a.ts', 10, ['email', 'phone', 'source'])], [group, contact]);
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'multiple-present',
        event: 'signup',
        group: 'contact',
        properties: ['phone', 'source'],
        path: 'src/a.ts',
        line: 10,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores optional properties outside groups and marks empty dynamic spreads inconclusive', () => {
    const before = snapshot([emit('src/a.ts', 10, ['email'])]);
    const after = snapshot([
      emit('src/a.ts', 10, ['email', 'source']),
      emit('src/b.ts', 30, [], true),
    ]);
    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'dynamic-properties',
        event: 'signup',
        group: 'identity',
        path: 'src/b.ts',
        line: 30,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps schema revision and call-site location in snapshot identity', () => {
    const before = snapshot([emit('src/a.ts', 10, ['email'])]);
    const after = { ...snapshot([emit('src/a.ts', 11, [])]), schemaRevision: 'rev-2' };
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('marks unavailable schema coverage inconclusive', () => {
    const result = compare(
      snapshot([emit('src/a.ts', 10, ['email'])], [group], false),
      snapshot([emit('src/a.ts', 10, [])], [group], false),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics[0]).toMatchObject({
      code: 'inconclusive',
      reason: 'incomplete-schema',
    });
  });

  it('rejects malformed, duplicate, and undeclared constraints', () => {
    const before = snapshot([emit('src/a.ts', 10, ['email'])]);
    expect(() =>
      compare(before, { ...before, groups: [{ ...group, properties: ['email'] }] }),
    ).toThrow('invalid alternative group');
    expect(() =>
      compare(before, { ...before, groups: [{ ...group, properties: ['email', 'email'] }] }),
    ).toThrow('duplicate alternative property');
    expect(() =>
      compare(before, { ...before, groups: [{ ...group, properties: ['email', 'missing'] }] }),
    ).toThrow('alternative property is not declared');
    expect(() =>
      compare(before, { ...before, emissions: [emit('../bad.ts', 10, ['email'])] }),
    ).toThrow('invalid call-site path');
  });

  it('sorts output independent of input order and never copies payload values', () => {
    const a = emit('src/a.ts', 10, ['email']);
    const b = {
      ...emit('src/b.ts', 20, []),
      properties: [{ name: 'email', type: 'string', value: 'private-value' }],
    };
    const before = snapshot([a, emit('src/b.ts', 20, ['user_id'])]);
    const after = snapshot([b as never as AnalyticsEventEmission, emit('src/a.ts', 10, [])]);
    const result = compare(before, after);
    const reordered = compare(
      snapshot(before.emissions.slice().reverse()),
      snapshot(after.emissions.slice().reverse()),
    );
    expect(result).toEqual(reordered);
    expect(JSON.stringify(result)).not.toContain('private-value');
  });
});
