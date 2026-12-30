import { describe, expect, it } from 'vitest';
import { compareDbtColumnClassificationLoss } from '../src/dbt-column-classification-loss.js';

const col = (name: string, classificationIds?: string[]) => ({ name, classificationIds });
const model = (
  uniqueId: string,
  columns: ReturnType<typeof col>[],
  metadataState: 'available' | 'unavailable' = 'available',
) => ({ uniqueId, metadataState, columns });
const inventory = (models: ReturnType<typeof model>[], complete = true) => ({ complete, models });
const compare = (base: object, head: object) =>
  compareDbtColumnClassificationLoss({ base: base as never, head: head as never });

describe('dbt column classification loss', () => {
  it('reports only removed members of normalized classification sets on retained columns', () => {
    const result = compare(
      inventory([
        model('model.pkg.same', [
          col('email', ['pii', 'regulated', 'other']),
          col('untouched', ['x']),
        ]),
        model('model.other.same', [col('email', ['elsewhere'])]),
      ]),
      inventory([
        model('model.pkg.same', [col('email', ['other', 'pii']), col('untouched', ['x'])]),
        model('model.other.same', [col('email', ['elsewhere'])]),
      ]),
    );
    expect(result.removedAssignments).toEqual([
      { modelId: 'model.pkg.same', columnName: 'email', classificationId: 'regulated' },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps missing columns, unavailable extraction and known empty lists distinct', () => {
    const result = compare(
      inventory([
        model('model.pkg.m', [col('gone', ['pii']), col('empty', ['pii'])]),
        model('model.pkg.unknown', [col('unknown', ['pii'])]),
      ]),
      inventory([
        model('model.pkg.m', []),
        model('model.pkg.unknown', [col('unknown')], 'unavailable'),
      ]),
    );
    expect(result.removedAssignments).toEqual([]);
    expect(result.uncomparable).toEqual([
      { modelId: 'model.pkg.m', columnName: 'empty', reason: 'column-missing' },
      { modelId: 'model.pkg.m', columnName: 'gone', reason: 'column-missing' },
      { modelId: 'model.pkg.unknown', reason: 'metadata-unavailable' },
    ]);
    const empty = compare(
      inventory([model('model.pkg.m', [col('email', ['pii'])])]),
      inventory([model('model.pkg.m', [col('email', [])])]),
    );
    expect(empty.removedAssignments).toEqual([
      { modelId: 'model.pkg.m', columnName: 'email', classificationId: 'pii' },
    ]);
  });

  it('withholds losses when head coverage is incomplete', () => {
    const result = compare(
      inventory([model('model.pkg.m', [col('email', ['pii'])])]),
      inventory([model('model.pkg.m', [col('email', [])])], false),
    );
    expect(result.removedAssignments).toEqual([]);
    expect(result.uncomparable).toEqual([{ reason: 'incomplete-head-coverage' }]);
    const incompleteBase = compare(
      inventory([model('model.pkg.m', [col('email', ['pii'])])], false),
      inventory([model('model.pkg.m', [col('email', [])])]),
    );
    expect(incompleteBase.removedAssignments).toEqual([]);
    expect(incompleteBase.uncomparable).toEqual([{ reason: 'incomplete-base-coverage' }]);
  });

  it('treats duplicate classification declarations as set members and rejects duplicate coordinates', () => {
    const result = compare(
      inventory([model('model.pkg.m', [col('email', ['pii', 'pii'])])]),
      inventory([model('model.pkg.m', [col('email', [])])]),
    );
    expect(result.removedAssignments).toEqual([
      { modelId: 'model.pkg.m', columnName: 'email', classificationId: 'pii' },
    ]);
    expect(() =>
      compare(
        inventory([model('model.pkg.m', [col('email', []), col('email', [])])]),
        inventory([]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', [])]),
        inventory([model('model.pkg.m', []), model('model.pkg.m', [])]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([model('model.pkg.m', [col('email'), col('email')], 'unavailable')]),
        inventory([]),
      ),
    ).toThrow();
    expect(() =>
      compare(
        inventory([]),
        inventory([model('model.pkg.m', [col('email'), col('email')], 'unavailable')]),
      ),
    ).toThrow();
  });
});
