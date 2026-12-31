import { describe, expect, it } from 'vitest';
import type { NormalizedLogEvent, StructuredLogContract } from '../src/structured-log-contract.js';
import { compareStructuredLogFieldRenames } from '../src/structured-log-field-renames.js';

const k = (value: string | number | boolean | null) => ({ kind: 'known' as const, value });
const u = { kind: 'unknown' as const };
const before: StructuredLogContract = {
  version: '1',
  events: [
    {
      name: 'request',
      fields: [
        { name: 'oldId', type: 'string', required: true, nullable: false },
        { name: 'oldCode', type: 'number', required: true, nullable: false },
      ],
    },
    {
      name: 'worker',
      fields: [{ name: 'oldId', type: 'string', required: true, nullable: false }],
    },
  ],
};
const after: StructuredLogContract = {
  version: '2',
  events: [
    {
      name: 'request',
      fields: [
        { name: 'newId', type: 'string', required: true, nullable: false },
        { name: 'newCode', type: 'number', required: true, nullable: false },
      ],
    },
    {
      name: 'worker',
      fields: [{ name: 'oldId', type: 'string', required: true, nullable: false }],
    },
  ],
};
const site = (
  id: string,
  line: number,
  names: readonly string[],
  event = 'request',
): NormalizedLogEvent & { id: string } => ({
  id,
  type: event,
  location: { path: 'src/log.ts', line },
  fields: names.map((name) => ({ name, value: k('sensitive') })),
});
const inv = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const run = (
  b: readonly (NormalizedLogEvent & { id: string })[],
  a: readonly (NormalizedLogEvent & { id: string })[],
  mappings = [{ event: 'request', from: 'oldId', to: 'newId' }],
) =>
  compareStructuredLogFieldRenames({
    before: inv(before),
    after: inv(after),
    beforeSites: b.map(({ id, type, location, fields }) => ({ id, event: type, location, fields })),
    afterSites: a.map(({ id, type, location, fields }) => ({ id, event: type, location, fields })),
    mappings,
  });

describe('structured log field renames', () => {
  it('tracks stable site IDs across moved lines and reports stale and intentional dual emission', () => {
    const result = run(
      [site('a', 4, ['oldId']), site('b', 8, ['oldId'])],
      [site('a', 40, ['oldId']), site('b', 80, ['oldId', 'newId'])],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'stale-producer',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'a',
        location: { path: 'src/log.ts', line: 40 },
      },
      {
        code: 'dual-emission',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'b',
        location: { path: 'src/log.ts', line: 80 },
      },
    ]);
  });

  it('does not cross-match events that share a field name and permits optional replacements', () => {
    const result = run(
      [site('a', 1, ['oldId']), site('w', 2, ['oldId'], 'worker')],
      [site('a', 3, ['newId'])],
    );
    expect(result.diagnostics).toEqual([]);
    const optional: StructuredLogContract = {
      ...after,
      events: after.events.map((event) =>
        event.name === 'request'
          ? {
              ...event,
              fields: event.fields.map((field) =>
                field.name === 'newId' ? { ...field, required: false, nullable: true } : field,
              ),
            }
          : event,
      ),
    };
    const noRequiredIssue = compareStructuredLogFieldRenames({
      before: inv(before),
      after: inv(optional),
      beforeSites: [
        {
          id: 'a',
          event: 'request',
          location: { path: 'src/log.ts', line: 1 },
          fields: [{ name: 'oldId', value: k('x') }],
        },
      ],
      afterSites: [
        {
          id: 'a',
          event: 'request',
          location: { path: 'src/log.ts', line: 2 },
          fields: [{ name: 'oldId', value: k('x') }],
        },
      ],
      mappings: [{ event: 'request', from: 'oldId', to: 'newId' }],
    });
    expect(noRequiredIssue.diagnostics).toEqual([]);
  });

  it('uses the emission validator for replacement type and unknown dynamic values', () => {
    const bad: NormalizedLogEvent & { id: string } = {
      ...site('a', 5, ['newId']),
      fields: [{ name: 'newId', value: k(42) }],
    };
    const dynamic: NormalizedLogEvent & { id: string } = {
      ...site('b', 6, ['newId']),
      fields: [{ name: 'newId', value: u }],
    };
    expect(
      run([site('a', 1, ['oldId']), site('b', 2, ['oldId'])], [bad, dynamic]).diagnostics,
    ).toEqual([
      {
        code: 'replacement-invalid',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'a',
        location: { path: 'src/log.ts', line: 5 },
        validation: 'type-mismatch',
      },
      {
        code: 'replacement-invalid',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'b',
        location: { path: 'src/log.ts', line: 6 },
        validation: 'unknown-value',
      },
    ]);
  });

  it('handles simultaneous renames and rejects duplicate mappings and site identities', () => {
    const multi = run(
      [
        {
          ...site('a', 1, ['oldId', 'oldCode']),
          fields: [
            { name: 'oldId', value: k('x') },
            { name: 'oldCode', value: k(1) },
          ],
        },
      ],
      [
        {
          ...site('a', 2, ['newId', 'newCode']),
          fields: [
            { name: 'newId', value: k('x') },
            { name: 'newCode', value: k(1) },
          ],
        },
      ],
      [
        { event: 'request', from: 'oldId', to: 'newId' },
        { event: 'request', from: 'oldCode', to: 'newCode' },
      ],
    );
    expect(multi.diagnostics).toEqual([]);
    expect(() =>
      run(
        [],
        [],
        [
          { event: 'request', from: 'oldId', to: 'newId' },
          { event: 'request', from: 'oldId', to: 'newCode' },
        ],
      ),
    ).toThrow('invalid input');
    expect(() => run([site('a', 1, ['oldId']), site('a', 3, ['oldId'])], [])).toThrow(
      'invalid input',
    );
  });

  it('rejects mappings whose event or replacement field is absent from the after contract', () => {
    expect(() =>
      run(
        [site('a', 1, ['oldId'])],
        [site('a', 2, ['oldId'])],
        [{ event: 'request', from: 'oldId', to: 'typoId' }],
      ),
    ).toThrow('invalid input');
    expect(() =>
      run(
        [site('a', 1, ['oldId'])],
        [site('a', 2, ['oldId'])],
        [{ event: 'removedEvent', from: 'oldId', to: 'newId' }],
      ),
    ).toThrow('invalid input');
  });

  it('reports missing evidence, incompleteness, and never returns field values', () => {
    const missing = run([site('a', 1, ['oldId'])], []);
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-evidence',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'a',
        location: { path: 'src/log.ts', line: 1 },
      },
    ]);
    const incomplete = compareStructuredLogFieldRenames({
      before: inv(before, false),
      after: inv(after),
      beforeSites: [],
      afterSites: [],
      mappings: [{ event: 'request', from: 'oldId', to: 'newId' }],
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(JSON.stringify(run([site('a', 1, ['oldId'])], [site('a', 2, ['oldId'])]))).not.toContain(
      'sensitive',
    );
  });

  it('reports missing evidence for each prior producer without a mapped field after the change', () => {
    const result = run(
      [site('a', 1, ['oldId']), site('b', 9, ['oldId']), site('c', 12, ['oldId'])],
      [site('a', 40, ['newId']), site('c', 42, ['unrelated'])],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-evidence',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'b',
        location: { path: 'src/log.ts', line: 9 },
      },
      {
        code: 'missing-evidence',
        event: 'request',
        from: 'oldId',
        to: 'newId',
        siteId: 'c',
        location: { path: 'src/log.ts', line: 42 },
      },
    ]);
  });
});
