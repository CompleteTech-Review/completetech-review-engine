import { describe, expect, it } from 'vitest';
import { compareModelOutputCollectionFormat } from '../src/model-output-collection-format.js';

const schema = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...extra,
});
const array = (items: unknown) => ({ type: 'array', items });
const string = (format?: string) => ({ type: 'string', ...(format ? { format } : {}) });

describe('ModelGuard output collection formats', () => {
  it('reports a lost format separately from replacement on retained string arrays', () => {
    expect(
      compareModelOutputCollectionFormat(
        schema({ emailList: array(string('email')), timestamps: array(string('date-time')) }),
        schema({ emailList: array(string()), timestamps: array(string('date')) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'lost-format',
        path: ['emailList', '$item'],
        beforeFormat: 'email',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'replaced-format',
        path: ['timestamps', '$item'],
        beforeFormat: 'date-time',
        afterFormat: 'date',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks segments through nested and dotted properties and ignores unchanged siblings', () => {
    const before = schema({
      group: schema({ 'contact.email': array(string('email')), stable: array(string('uuid')) }),
      other: schema({ 'contact.email': array(string('uri')) }),
    });
    const after = schema({
      group: schema({ 'contact.email': array(string()), stable: array(string('uuid')) }),
      other: schema({ 'contact.email': array(string('uri-template')) }),
    });
    expect(compareModelOutputCollectionFormat(before, after).diagnostics).toEqual([
      {
        code: 'lost-format',
        path: ['group', 'contact.email', '$item'],
        beforeFormat: 'email',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'replaced-format',
        path: ['other', 'contact.email', '$item'],
        beforeFormat: 'uri',
        afterFormat: 'uri-template',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores ordinary schema annotations and arrays without a prior explicit format', () => {
    expect(
      compareModelOutputCollectionFormat(
        schema({ unformatted: array(string()), numbers: array({ type: 'number' }) }),
        schema({ unformatted: array(string('email')), numbers: array({ type: 'number' }) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compareModelOutputCollectionFormat(
        schema(
          { value: array(string('email')) },
          { $schema: 'https://json-schema.org/draft/2020-12/schema' },
        ),
        schema(
          { value: array(string()) },
          { $schema: 'https://json-schema.org/draft/2020-12/schema' },
        ),
      ).status,
    ).toBe('complete');
  });

  it('marks uncertain retained arrays, missing items, tuples, references and unsupported dialects inconclusive', () => {
    const valid = schema({ values: array(string('email')) });
    const uncertain = [
      schema({ values: { type: 'array' } }),
      schema({ values: { type: 'array', items: [string('email')] } }),
      schema({ values: array({ $ref: '#/$defs/Email' }) }),
      schema({ values: array({ type: 'string', anyOf: [string('email')] }) }),
      schema({ values: array(string()) }, { $schema: 'https://json-schema.org/draft/unsupported' }),
    ];
    for (const candidate of uncertain)
      expect(compareModelOutputCollectionFormat(valid, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
  });

  it('keeps the model inferred ceiling and rejects oversized decoded graphs', () => {
    const valid = schema({ values: array(string('email')) });
    expect(compareModelOutputCollectionFormat(valid, valid)).toMatchObject({
      evidenceLevel: 'model_inferred',
      status: 'complete',
    });
    expect(() =>
      compareModelOutputCollectionFormat(
        valid,
        schema(
          Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array(string())])),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });
});
