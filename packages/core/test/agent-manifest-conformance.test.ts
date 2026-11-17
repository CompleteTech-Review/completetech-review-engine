import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { AgentManifestV1Schema } from '../src/agent.js';
import { validateInventory, type Validators } from './support/agent-manifest-conformance.js';

const schemaPath = fileURLToPath(
  new URL('../../../schemas/agent-manifest.v1.schema.json', import.meta.url),
);
const examplesPath = fileURLToPath(new URL('../../../schemas/examples/', import.meta.url));
const publishedSchema: unknown = JSON.parse(readFileSync(schemaPath, 'utf8'));
const validate = new Ajv2020({ strict: true }).compile(publishedSchema as object);
const validators: Validators = {
  schema: (value) => Boolean(validate(value)),
  runtime: (value) => AgentManifestV1Schema.safeParse(value),
};
const example = JSON.parse(readFileSync(join(examplesPath, 'agent-dedicated.v1.json'), 'utf8'));

function withInventory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-agent-inventory-'));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
function put(directory: string, name: string, value: unknown): void {
  writeFileSync(join(directory, name), JSON.stringify(value));
}

describe('illustrative V1 manifest inventory', () => {
  it('discovers and validates every direct illustrative example with the published schema and parser', () => {
    const names = validateInventory(examplesPath, validators);
    expect(names).toContain('agent-dedicated.v1.json');
    expect(names).toContain('agent-fusible.v1.json');
  });
  it('discovers a newly added third file in deterministic order', () => {
    withInventory((dir) => {
      for (const name of ['agent-z.v1.json', 'agent-a.v1.json', 'agent-new.v1.json'])
        put(dir, name, example);
      expect(validateInventory(dir, validators)).toEqual([
        'agent-a.v1.json',
        'agent-new.v1.json',
        'agent-z.v1.json',
      ]);
    });
  });
  it('rejects empty inventories and unexpected agent-like names', () => {
    withInventory((dir) => {
      expect(() => validateInventory(dir, validators)).toThrow('agent inventory: empty');
      put(dir, 'agent-invalid.v2.json', example);
      expect(() => validateInventory(dir, validators)).toThrow(
        'agent-invalid.v2.json: unexpected agent inventory entry',
      );
    });
  });
  it.each([
    'agent-extra.v1.json\n',
    'agent-extra.v1.json\r',
    'agent-extra.v1.json.trailing',
    'Agent-extra.v1.json',
  ])('rejects an unexpected agent-like filename %j', (name) => {
    withInventory((dir) => {
      put(dir, name, example);
      expect(() => validateInventory(dir, validators)).toThrow('unexpected agent inventory entry');
    });
  });
  it('rejects agent-named directories and symlinks', () => {
    withInventory((dir) => {
      mkdirSync(join(dir, 'agent-dir.v1.json'));
      expect(() => validateInventory(dir, validators)).toThrow(
        'agent-dir.v1.json: unexpected agent inventory entry',
      );
    });
    withInventory((dir) => {
      put(dir, 'target.json', example);
      symlinkSync('target.json', join(dir, 'agent-link.v1.json'));
      expect(() => validateInventory(dir, validators)).toThrow(
        'agent-link.v1.json: unexpected agent inventory entry',
      );
    });
  });
  it('reports malformed JSON by filename', () => {
    withInventory((dir) => {
      writeFileSync(join(dir, 'agent-bad.v1.json'), '{');
      expect(() => validateInventory(dir, validators)).toThrow(
        'agent-bad.v1.json: invalid JSON or unreadable file',
      );
    });
  });
  it.each([
    ['required', { ...example, key: undefined }],
    ['nested', { ...example, applicability: { ...example.applicability, paths: [] } }],
    ['unknown', { ...example, unknownField: true }],
    ['nested unknown', { ...example, budget: { ...example.budget, extra: true } }],
    ['budget', { ...example, budget: { ...example.budget, maxTurns: 101 } }],
    ['fusion', { ...example, fusion: { ...example.fusion, attribution: 'shared' } }],
  ])('rejects invalid %s fields', (_name, value) => {
    withInventory((dir) => {
      put(dir, 'agent-invalid.v1.json', value);
      expect(() => validateInventory(dir, validators)).toThrow(
        'agent-invalid.v1.json: invalid manifest',
      );
    });
  });
  it('rejects schema/parser disagreement and a changed runtime result', () => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      expect(() => validateInventory(dir, { ...validators, schema: () => false })).toThrow(
        'schema/runtime disagreement',
      );
      expect(() =>
        validateInventory(dir, { ...validators, runtime: () => ({ success: true, data: {} }) }),
      ).toThrow('runtime changed manifest');
    });
  });
});
