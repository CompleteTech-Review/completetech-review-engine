import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import { AGENT_COUNT, AgentManifestV1Schema } from '../src/agent.js';
import type { Validators } from './support/agent-manifest-conformance.js';
import { validateSpecialistInventory } from './support/specialist-inventory.js';

const schemaPath = fileURLToPath(
  new URL('../../../schemas/agent-manifest.v1.schema.json', import.meta.url),
);
const specialistsPath = fileURLToPath(new URL('../../../schemas/specialists/', import.meta.url));
const publishedSchema: unknown = JSON.parse(readFileSync(schemaPath, 'utf8'));
const validate = new Ajv2020({ strict: true }).compile(publishedSchema as object);
const validators: Validators = {
  schema: (value) => Boolean(validate(value)),
  runtime: (value) => AgentManifestV1Schema.safeParse(value),
};

const catalog = [
  { key: 'alpha', name: 'Alpha' },
  { key: 'beta', name: 'Beta' },
];
// Standalone synthetic declarations, independent of both illustrative example files.
function declaration(key: string, name: string) {
  return {
    schemaVersion: 1,
    key,
    name,
    version: '1.0.0',
    scope: 'Synthetic test scope',
    disciplines: [key],
    applicability: { paths: ['**/*'], languages: [], changeSignals: [] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: 'rubric-test', version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: { rule: 'medium' },
    budgetWeight: 1,
    budget: { maxTurns: 1, maxInputTokens: 100, maxOutputTokens: 100, timeoutMs: 1000 },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: 'preset-test', version: '1.0.0' },
    workflowRef: { key: 'workflow-test', version: '1.0.0' },
    outputs: ['findings'],
  };
}
function put(dir: string, key: string, value: unknown) {
  writeFileSync(join(dir, `agent-${key}.v1.json`), JSON.stringify(value));
}
function withInventory(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-specialist-inventory-'));
  try {
    for (const { key, name } of catalog) put(dir, key, declaration(key, name));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const check = (dir: string) => validateSpecialistInventory(dir, catalog, 2, validators);

describe('versioned specialist inventory', () => {
  it('documents the conformance coverage and limits for the AccessFirst example', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/accessfirst-manifest-example.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(doc).toContain('(agent-manifest-conformance.md)');
    expect(doc).toContain('core CI checks all 30 canonical specialist declarations');
    expect(doc).toContain('including AccessFirst');
    expect(doc).toContain('original-source import and comparison remain open under #236');
    expect(doc).toContain('No remaining #790 acceptance criterion blocks this passive example');
    expect(doc).not.toContain('The open #790 dependency remains a hold');
  });
  it('validates exactly the 30 canonical catalog declarations', () => {
    expect(
      validateSpecialistInventory(specialistsPath, AGENT_CATALOG, AGENT_COUNT, validators),
    ).toHaveLength(30);
  });
  it('accepts a complete independent synthetic inventory', () => {
    withInventory((dir) =>
      expect(check(dir)).toEqual(['agent-alpha.v1.json', 'agent-beta.v1.json']),
    );
  });
  it('rejects absent, extra, and unrecognized files', () => {
    withInventory((dir) => {
      rmSync(join(dir, 'agent-beta.v1.json'));
      expect(() => check(dir)).toThrow('filenames do not match catalog');
    });
    withInventory((dir) => {
      writeFileSync(join(dir, 'notes.json'), '{}');
      expect(() => check(dir)).toThrow('filenames do not match catalog');
    });
    withInventory((dir) => {
      put(dir, 'gamma', declaration('gamma', 'Gamma'));
      expect(() => check(dir)).toThrow('filenames do not match catalog');
    });
  });
  it('rejects malformed data and symlinks', () => {
    withInventory((dir) => {
      writeFileSync(join(dir, 'agent-alpha.v1.json'), '{');
      expect(() => check(dir)).toThrow('invalid JSON or unreadable file');
    });
    withInventory((dir) => {
      rmSync(join(dir, 'agent-alpha.v1.json'));
      symlinkSync('agent-beta.v1.json', join(dir, 'agent-alpha.v1.json'));
      expect(() => check(dir)).toThrow('unexpected agent inventory entry');
    });
  });
  it.each([
    ['schema', { ...declaration('alpha', 'Alpha'), budget: { maxTurns: 0 } }, 'invalid manifest'],
    [
      'key',
      { ...declaration('alpha', 'Alpha'), key: 'beta' },
      'catalog identity or discipline mismatch',
    ],
    [
      'name',
      { ...declaration('alpha', 'Alpha'), name: 'Beta' },
      'catalog identity or discipline mismatch',
    ],
    [
      'discipline',
      { ...declaration('alpha', 'Alpha'), disciplines: ['beta'] },
      'catalog identity or discipline mismatch',
    ],
    [
      'extra discipline',
      { ...declaration('alpha', 'Alpha'), disciplines: ['alpha', 'beta'] },
      'catalog identity or discipline mismatch',
    ],
  ])('rejects %s errors', (_case, manifest, message) => {
    withInventory((dir) => {
      put(dir, 'alpha', manifest);
      expect(() => check(dir)).toThrow(message);
    });
  });
  it('rejects swapped complete declarations, duplicate identities, and invalid catalogs', () => {
    withInventory((dir) => {
      put(dir, 'alpha', declaration('beta', 'Beta'));
      put(dir, 'beta', declaration('alpha', 'Alpha'));
      expect(() => check(dir)).toThrow('catalog identity or discipline mismatch');
    });
    withInventory((dir) => {
      put(dir, 'beta', declaration('alpha', 'Alpha'));
      expect(() => check(dir)).toThrow('catalog identity or discipline mismatch');
      expect(() =>
        validateSpecialistInventory(dir, [catalog[0]!, catalog[0]!], 2, validators),
      ).toThrow('invalid catalog');
      expect(() => validateSpecialistInventory(dir, catalog, 30, validators)).toThrow(
        'invalid catalog',
      );
    });
  });
});
