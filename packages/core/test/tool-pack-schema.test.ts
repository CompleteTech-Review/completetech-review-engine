import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

const schema = JSON.parse(
  readFileSync(new URL('../../../schemas/tool-pack.v1.schema.json', import.meta.url), 'utf8'),
) as object;
const validate = new Ajv2020({ strict: true, ownProperties: true }).compile(schema);

const tool = { version: '1.2.3', normalizer: 'sarif' };
const pack = { schemaVersion: 1, tools: { 'example-report': tool } };

describe('tool pack metadata v1', () => {
  it('accepts the published synthetic tool pack', () => {
    const example: unknown = JSON.parse(
      readFileSync(new URL('../../../schemas/examples/tool-pack.v1.json', import.meta.url), 'utf8'),
    );
    expect(validate(example)).toBe(true);
  });

  it.each([
    { tools: pack.tools },
    { ...pack, schemaVersion: 2 },
    { schemaVersion: 1 },
    { ...pack, tools: {} },
    { ...pack, tools: [tool] },
    { ...pack, extra: true },
  ])('rejects invalid pack structure %j', (input) => {
    expect(validate(input)).toBe(false);
  });

  it.each(['', 'Example', 'example/report', 'example-report\n', 'a'.repeat(65)])(
    'rejects invalid tool identifier %j',
    (id) => {
      expect(validate({ ...pack, tools: { [id]: tool } })).toBe(false);
    },
  );

  it.each(['latest', '1.*', '^1.2.3', '1.02.3', '1.2.3\n', 123])(
    'rejects invalid version %j',
    (version) => {
      expect(validate({ ...pack, tools: { 'example-report': { ...tool, version } } })).toBe(false);
    },
  );

  it.each([
    { normalizer: 'sarif' },
    { version: '1.2.3' },
    { ...tool, normalizer: 'unknown-format' },
    { ...tool, config: {} },
  ])('rejects invalid tool declarations %j', (declaration) => {
    expect(validate({ ...pack, tools: { 'example-report': declaration } })).toBe(false);
  });
});
