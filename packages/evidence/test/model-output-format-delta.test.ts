import { describe, expect, it } from 'vitest';
import { compareModelOutputFormats } from '../src/model-output-format-delta.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const stringField = (format?: unknown) => ({
  type: 'string',
  ...(format === undefined ? {} : { format }),
});
const objectField = (properties: Record<string, unknown>) => ({ type: 'object', properties });

describe('ModelGuard output format delta', () => {
  it('reports newly annotated, removed, and changed formats on retained string paths', () => {
    expect(
      compareModelOutputFormats(
        schema({
          email: stringField('email'),
          legacy: stringField('hostname'),
          nested: objectField({ value: stringField('date') }),
        }),
        schema({
          email: stringField('uri'),
          legacy: stringField(),
          nested: objectField({ value: stringField('date-time') }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'changed-format',
          path: ['email'],
          beforeFormat: 'email',
          afterFormat: 'uri',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-format',
          path: ['legacy'],
          beforeFormat: 'hostname',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-format',
          path: ['nested', 'value'],
          beforeFormat: 'date',
          afterFormat: 'date-time',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports newly added formats, while stable or absent formats and unrelated properties are quiet', () => {
    const result = compareModelOutputFormats(
      schema({ stable: stringField('email'), absent: stringField(), untouched: stringField() }),
      schema({
        stable: stringField('email'),
        absent: stringField(),
        untouched: stringField('uri'),
        extra: stringField('hostname'),
      }),
    );
    expect(result).toMatchObject({ status: 'complete', evidenceLevel: 'model_inferred' });
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-annotated-format',
        path: ['untouched'],
        afterFormat: 'uri',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps dotted property names distinct from nested paths', () => {
    const result = compareModelOutputFormats(
      schema({
        'user.email': stringField('email'),
        user: objectField({ email: stringField('email') }),
      }),
      schema({
        'user.email': stringField('uri'),
        user: objectField({ email: stringField('uri') }),
      }),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'changed-format', path: ['user', 'email'] },
      { code: 'changed-format', path: ['user.email'] },
    ]);
  });

  it('makes invalid format values and unsupported or ambiguous schemas inconclusive', () => {
    const valid = schema({ value: stringField('email') });
    const unsupported = [
      schema({ value: { type: 'string', format: 12 } }),
      schema({ value: { type: 'string', format: '' } }),
      schema({ value: { type: 'number', format: 'email' } }),
      schema({ value: { anyOf: [{ type: 'string', format: 'email' }] } }),
      schema({ value: { $ref: '#/$defs/Value' } }),
      schema({ value: stringField('email') }),
    ];
    for (const candidate of unsupported.slice(0, -1)) {
      expect(compareModelOutputFormats(valid, candidate).status).toBe('inconclusive');
      expect(compareModelOutputFormats(candidate, valid).status).toBe('inconclusive');
    }
    expect(compareModelOutputFormats(valid, schema({ value: objectField({}) })).status).toBe(
      'inconclusive',
    );
  });

  it('does not expose unsupported schema text in diagnostics', () => {
    const result = compareModelOutputFormats(schema({ secret: stringField() }), {
      type: 'object',
      properties: {
        secret: { type: 'string', format: 'email', description: 'private example text' },
      },
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
    expect(JSON.stringify(result)).not.toContain('private example text');
  });

  it('enforces traversal bounds on decoded inputs', () => {
    const valid = schema({ value: stringField() });
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelOutputFormats(valid, cycle)).toThrow('invalid or oversized input');
    let deep: unknown = stringField();
    for (let index = 0; index < 13; index++) {
      deep = { type: 'object', properties: { child: deep } };
    }
    expect(() => compareModelOutputFormats(valid, deep)).toThrow('invalid or oversized input');
  });
});
