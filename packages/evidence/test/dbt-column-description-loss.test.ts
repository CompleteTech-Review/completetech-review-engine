import { describe, expect, it } from 'vitest';
import { compareDbtColumnDescriptionLoss } from '../src/dbt-column-description-loss.js';

const col = (name: string, classificationIds: string[], description?: unknown, line?: number) => ({
  name,
  classificationIds,
  ...(description === undefined ? {} : { description }),
  ...(line === undefined ? {} : { line }),
});
const model = (uniqueId: string, columns: ReturnType<typeof col>[], path?: string) => ({
  uniqueId,
  columns,
  ...(path === undefined ? {} : { path }),
});
const inventory = (models: ReturnType<typeof model>[], complete = true) => ({ complete, models });
const compare = (base: object, head: object) =>
  compareDbtColumnDescriptionLoss({ base: base as never, head: head as never });

describe('dbt column description loss', () => {
  it('reports populated descriptions becoming explicitly blank for the same classified column', () => {
    const result = compare(
      inventory([
        model(
          'model.pkg.customer',
          [
            col('email', ['pii'], { kind: 'text', value: 'Customer email' }, 8),
            col('resolved', ['pii'], { kind: 'doc_ref', resolved: true }, 9),
            col('kept', ['pii'], { kind: 'text', value: 'Still documented' }),
          ],
          'models/customer.sql',
        ),
      ]),
      inventory([
        model(
          'model.pkg.customer',
          [
            col('email', ['pii'], { kind: 'text', value: '   ' }, 8),
            col('resolved', ['pii'], { kind: 'text', value: '' }, 9),
            col('kept', ['pii'], { kind: 'text', value: 'Still documented' }),
          ],
          'models/customer.sql',
        ),
      ]),
    );
    expect(result.losses).toEqual([
      {
        modelId: 'model.pkg.customer',
        columnName: 'email',
        source: { path: 'models/customer.sql', line: 8 },
      },
      {
        modelId: 'model.pkg.customer',
        columnName: 'resolved',
        source: { path: 'models/customer.sql', line: 9 },
      },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('does not join moved files or identically named columns on unrelated models', () => {
    const result = compare(
      inventory([
        model(
          'model.pkg.a',
          [col('email', ['pii'], { kind: 'text', value: 'Email' })],
          'old/a.sql',
        ),
        model('model.pkg.b', [col('email', ['pii'], { kind: 'text', value: 'Email' })]),
      ]),
      inventory([
        model('model.pkg.a', [col('email', ['pii'], { kind: 'text', value: '' })], 'new/a.sql'),
        model('model.pkg.other', [col('email', ['pii'], { kind: 'text', value: '' })]),
        model('model.pkg.b', [col('email', ['pii'], { kind: 'text', value: 'Email' })]),
      ]),
    );
    expect(result.losses).toEqual([
      { modelId: 'model.pkg.a', columnName: 'email', source: { path: 'new/a.sql' } },
    ]);
  });

  it('distinguishes unresolved references and absent metadata from explicit blanks', () => {
    const result = compare(
      inventory([
        model('model.pkg.m', [
          col('unresolved-before', ['pii'], { kind: 'doc_ref', resolved: false }),
          col('absent-before', ['pii']),
          col('unresolved-after', ['pii'], { kind: 'text', value: 'Known' }),
          col('absent-after', ['pii'], { kind: 'text', value: 'Known' }),
        ]),
      ]),
      inventory([
        model('model.pkg.m', [
          col('unresolved-before', ['pii'], { kind: 'text', value: '' }),
          col('absent-before', ['pii'], { kind: 'text', value: '' }),
          col('unresolved-after', ['pii'], { kind: 'doc_ref', resolved: false }),
          col('absent-after', ['pii']),
        ]),
      ]),
    );
    expect(result.losses).toEqual([]);
    expect(result.uncomparable).toEqual([
      { modelId: 'model.pkg.m', columnName: 'absent-after', reason: 'description-metadata-absent' },
      {
        modelId: 'model.pkg.m',
        columnName: 'absent-before',
        reason: 'description-metadata-absent',
      },
      {
        modelId: 'model.pkg.m',
        columnName: 'unresolved-after',
        reason: 'unresolved-doc-reference',
      },
      {
        modelId: 'model.pkg.m',
        columnName: 'unresolved-before',
        reason: 'unresolved-doc-reference',
      },
    ]);
  });

  it('requires unchanged classification identity and complete inventories', () => {
    const base = inventory([
      model('model.pkg.m', [
        col('changed-class', ['pii'], { kind: 'text', value: 'Known' }),
        col('gone', ['pii'], { kind: 'text', value: 'Known' }),
        col('same', ['pii'], { kind: 'text', value: 'Known' }),
      ]),
    ]);
    const head = inventory([
      model('model.pkg.m', [
        col('changed-class', ['finance'], { kind: 'text', value: '' }),
        col('same', ['pii'], { kind: 'text', value: '' }),
      ]),
    ]);
    expect(compare(base, head).losses).toEqual([{ modelId: 'model.pkg.m', columnName: 'same' }]);
    expect(compare(base, inventory(head.models, false))).toMatchObject({
      losses: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
    });
    expect(compare(inventory(base.models, false), head)).toMatchObject({
      losses: [],
      uncomparable: [{ reason: 'incomplete-base-coverage' }],
    });
  });

  it('ignores already undocumented columns and removed models, and rejects duplicate coordinates', () => {
    expect(
      compare(
        inventory([
          model('model.pkg.m', [
            col('blank', ['pii'], { kind: 'text', value: ' ' }),
            col('gone', ['pii'], { kind: 'text', value: 'Known' }),
          ]),
        ]),
        inventory([]),
      ).losses,
    ).toEqual([]);
    expect(() =>
      compare(
        inventory([
          model('model.pkg.m', [
            col('x', ['pii'], { kind: 'text', value: '' }),
            col('x', ['pii'], { kind: 'text', value: '' }),
          ]),
        ]),
        inventory([]),
      ),
    ).toThrow();
  });
});
