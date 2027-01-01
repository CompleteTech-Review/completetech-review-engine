import { describe, expect, it } from 'vitest';
import {
  compareDbtRetentionPathDelays,
  type DbtRetentionPathDelaySnapshot,
} from '../src/dbt-retention-path-delays.js';

const snapshot = (
  revision: string,
  steps: DbtRetentionPathDelaySnapshot['steps'],
  patch: Partial<DbtRetentionPathDelaySnapshot> = {},
): DbtRetentionPathDelaySnapshot => ({
  repository: 'acme/warehouse',
  revision,
  inventoryComplete: true,
  copies: [
    {
      source: 'model.raw_customer',
      destination: 'model.customer_copy',
      deadlineMs: 100,
      retentionLimitMs: 100,
      terminalStepIds: ['finish'],
      sourceLocation: { path: 'models/raw.yml', line: 2 },
      destinationLocation: { path: 'models/copy.yml', line: 8 },
    },
  ],
  steps,
  ...patch,
});

const step = (
  id: string,
  dependsOn: string[],
  maxDelayMs: number,
  source = 'model.raw_customer',
  destination = id === 'finish' ? 'model.customer_copy' : `stage.${id}`,
) => ({ id, source, destination, dependsOn, maxDelayMs });

const compare = (base: DbtRetentionPathDelaySnapshot, head: DbtRetentionPathDelaySnapshot) =>
  compareDbtRetentionPathDelays({
    baseRepository: 'acme/warehouse',
    baseRevision: 'before',
    headRepository: 'acme/warehouse',
    headRevision: 'after',
    base,
    head,
  });

describe('dbt retention path delays', () => {
  it('uses the slowest branch in a diamond, counts shared steps once, and returns a stable chain', () => {
    const steps = [
      step('start', [], 20),
      step('left', ['start'], 25),
      step('right', ['start'], 30),
      step('finish', ['left', 'right'], 40),
    ];
    const output = compare(snapshot('before', steps), snapshot('after', steps));
    expect(output.newlyOverBudget).toEqual([]);
    const changed = steps.map((item) =>
      item.id === 'finish' ? { ...item, maxDelayMs: 55 } : item,
    );
    const over = compare(snapshot('before', steps), snapshot('after', changed));
    expect(over.newlyOverBudget).toEqual([
      expect.objectContaining({
        source: 'model.raw_customer',
        destination: 'model.customer_copy',
        budgetMs: 100,
        worstCaseDelayMs: 105,
        contributingChain: ['start', 'right', 'finish'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('treats equality as within budget and catches an already overdue intermediate copy', () => {
    const exact = [step('finish', [], 100)];
    expect(compare(snapshot('before', exact), snapshot('after', exact)).newlyOverBudget).toEqual(
      [],
    );
    const baseIntermediate = [
      step('start', [], 60, 'model.raw_customer', 'model.intermediate'),
      step('finish', ['start'], 30, 'model.intermediate', 'model.customer_copy'),
    ];
    const overdueIntermediate = [
      ...baseIntermediate.slice(0, 1),
      { ...baseIntermediate[1]!, maxDelayMs: 50 },
    ];
    expect(
      compare(snapshot('before', baseIntermediate), snapshot('after', overdueIntermediate))
        .newlyOverBudget,
    ).toHaveLength(1);
  });

  it('reports a changed downstream dependency and preserves both endpoint identities', () => {
    const base = [step('start', [], 20), step('finish', ['start'], 20)];
    const head = [step('start', [], 20), step('slow', ['start'], 70), step('finish', ['slow'], 20)];
    const result = compare(snapshot('before', base), snapshot('after', head)).newlyOverBudget;
    expect(result[0]).toMatchObject({
      source: 'model.raw_customer',
      destination: 'model.customer_copy',
      contributingChain: ['start', 'slow', 'finish'],
      worstCaseDelayMs: 110,
    });
  });

  it('marks cycles, missing timing, incomplete inventory, and unsafe totals unknown', () => {
    const cases = [
      [step('start', ['finish'], 10), step('finish', ['start'], 10)],
      [step('finish', [], null as unknown as number)],
      [
        step('start', [], Number.MAX_SAFE_INTEGER),
        step('finish', ['start'], Number.MAX_SAFE_INTEGER),
      ],
    ];
    for (const steps of cases) {
      const result = compare(snapshot('before', []), snapshot('after', steps));
      expect(result.unknown).toHaveLength(1);
      expect(result.newlyOverBudget).toEqual([]);
    }
    const incomplete = compare(
      snapshot('before', [step('finish', [], 10)]),
      snapshot('after', [step('finish', [], 150)], { inventoryComplete: false }),
    );
    expect(incomplete.unknown).toHaveLength(1);
  });

  it('requires exact pins and rejects malformed and duplicate identities', () => {
    expect(() => compare(snapshot('wrong', []), snapshot('after', []))).toThrow(
      'invalid normalized input',
    );
    const duplicate = snapshot('after', [], {
      copies: [
        {
          source: 'model.raw_customer',
          destination: 'model.customer_copy',
          deadlineMs: 100,
          retentionLimitMs: 100,
          terminalStepIds: ['finish'],
        },
        {
          source: 'model.raw_customer',
          destination: 'model.customer_copy',
          deadlineMs: 100,
          retentionLimitMs: 100,
          terminalStepIds: ['finish'],
        },
      ],
    });
    expect(() => compare(snapshot('before', []), duplicate)).toThrow('invalid normalized input');
  });
});
