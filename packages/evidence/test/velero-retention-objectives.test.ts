import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRetentionObjectives,
  type VeleroRetentionObjectivesInput,
} from '../src/velero-retention-objectives.js';

const objective = (namespace: string, name: string, quantity: number, unit: 'hour' | 'day') => ({
  namespace,
  name,
  quantity,
  unit,
});

const schedule = (
  namespace: string,
  name: string,
  quantity: number | undefined,
  unit: 'hour' | 'day' = 'hour',
  line = 1,
) => ({
  namespace,
  name,
  source: { file: 'config/velero.yaml', line },
  lifetime:
    quantity === undefined
      ? { status: 'unresolved' as const }
      : { status: 'resolved' as const, quantity, unit },
});

const run = (input: VeleroRetentionObjectivesInput) => reviewVeleroRetentionObjectives(input);

describe('reviewVeleroRetentionObjectives', () => {
  it('compares equivalent lifetimes in different units exactly', () => {
    const report = run({
      inventoryComplete: true,
      objectives: [objective('team-a', 'nightly', 7, 'day')],
      schedules: [schedule('team-a', 'nightly', 168)],
    });
    expect(report.assessments[0]).toMatchObject({
      namespace: 'team-a',
      name: 'nightly',
      status: 'sufficient',
      declaredSeconds: '604800',
      requiredSeconds: '604800',
      sources: [{ file: 'config/velero.yaml', line: 1 }],
    });
  });

  it('reports a shortfall only for a known matching objective', () => {
    const report = run({
      inventoryComplete: true,
      objectives: [objective('team-a', 'nightly', 2, 'day')],
      schedules: [schedule('team-a', 'nightly', 24)],
    });
    expect(report.assessments[0]).toMatchObject({ status: 'shortfall', declaredSeconds: '86400' });
  });

  it('keeps namespaces separate', () => {
    const report = run({
      inventoryComplete: true,
      objectives: [
        objective('team-a', 'nightly', 2, 'day'),
        objective('team-b', 'nightly', 2, 'day'),
      ],
      schedules: [schedule('team-a', 'nightly', 48)],
    });
    expect(
      report.assessments.map(({ namespace, status, uncertaintyReasons }) => [
        namespace,
        status,
        uncertaintyReasons,
      ]),
    ).toEqual([
      ['team-a', 'sufficient', []],
      ['team-b', 'unknown', ['missing-declaration']],
    ]);
  });

  it('marks incomplete inventory, unresolved lifetime, absent default, and conflicts distinctly', () => {
    const report = run({
      inventoryComplete: false,
      objectives: [
        objective('team-a', 'incomplete', 1, 'day'),
        objective('team-a', 'unresolved', 1, 'day'),
        objective('team-a', 'defaulted', 1, 'day'),
        objective('team-a', 'conflict', 1, 'day'),
      ],
      schedules: [
        schedule('team-a', 'incomplete', 24),
        schedule('team-a', 'unresolved', undefined),
        {
          namespace: 'team-a',
          name: 'defaulted',
          source: { file: 'config/velero.yaml', line: 3 },
          lifetime: { status: 'missing-default' },
        },
        schedule('team-a', 'conflict', 24, 'hour', 4),
        schedule('team-a', 'conflict', 48, 'hour', 5),
      ],
    });
    expect(
      report.assessments.map(({ status, uncertaintyReasons }) => [status, uncertaintyReasons]),
    ).toEqual([
      ['unknown', ['conflicting-declarations', 'incomplete-inventory']],
      ['unknown', ['incomplete-inventory', 'missing-default']],
      ['unknown', ['incomplete-inventory']],
      ['unknown', ['incomplete-inventory', 'unresolved-lifetime']],
    ]);
  });

  it('keeps overflowed canonical duration as uncertainty without rounding', () => {
    const report = run({
      inventoryComplete: true,
      objectives: [objective('team-a', 'long', Number.MAX_SAFE_INTEGER, 'day')],
      schedules: [schedule('team-a', 'long', Number.MAX_SAFE_INTEGER, 'day')],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['duration-overflow'],
    });
  });

  it('keeps omitted configuration unknown and validates bounded normalized input', () => {
    const report = run({
      inventoryComplete: true,
      objectives: [objective('team-a', 'nightly', 1, 'day')],
      schedules: [],
    });
    expect(report.assessments[0]?.uncertaintyReasons).toEqual(['missing-declaration']);
    expect(() =>
      run({
        inventoryComplete: true,
        objectives: [],
        schedules: [schedule('bad namespace', 'nightly', 1)],
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
