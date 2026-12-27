import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import MarkdownIt from 'markdown-it';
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
const exampleNames = ['agent-dedicated.v1.json', 'agent-fusible.v1.json'];
const example = JSON.parse(readFileSync(join(examplesPath, 'agent-dedicated.v1.json'), 'utf8'));
const pipelineGuardDoc = new URL(
  '../../../docs/architecture/pipelineguard-manifest-example.md',
  import.meta.url,
);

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

it('validates the documented FrontendForge illustration with the published schema and parser', () => {
  const docPath = new URL(
    '../../../docs/architecture/frontendforge-manifest-example.md',
    import.meta.url,
  );
  const markdown = readFileSync(docPath, 'utf8');
  const manifestBlock = new MarkdownIt()
    .parse(markdown, {})
    .find((token) => token.type === 'fence' && token.info.trim() === 'json');
  expect(manifestBlock, 'FrontendForge illustration needs a JSON code block').toBeDefined();

  const manifest: unknown = JSON.parse(manifestBlock!.content);
  expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
  expect(validators.runtime(manifest)).toEqual({ success: true, data: manifest });
  expect(manifest).toMatchObject({ key: 'frontendforge' });
});

describe('illustrative V1 manifest inventory', () => {
  it('keeps the documented RaceWatch example distinct, valid, and linked to existing support', () => {
    const docUrl = new URL(
      '../../../docs/architecture/racewatch-manifest-example.md',
      import.meta.url,
    );
    const doc = readFileSync(docUrl, 'utf8');
    const block = /```json\s*([\s\S]*?)\s*```/.exec(doc);
    expect(block).not.toBeNull();
    const manifest: unknown = JSON.parse(block![1]!);
    const canonical = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-race-watch.v1.json', import.meta.url),
        'utf8',
      ),
    );
    expect(validate(manifest)).toBe(true);
    expect(AgentManifestV1Schema.safeParse(manifest).success).toBe(true);
    expect(manifest).toHaveProperty('key', 'race-watch-example');
    expect((manifest as { key: string }).key).not.toBe(canonical.key);
    for (const path of [
      '../../schemas/specialists/agent-race-watch.v1.json',
      'specialist-inventory.md',
      'agent-manifest-conformance.md',
      '../operations/register-specialists.md',
      'specialist-eligibility.md',
    ]) {
      expect(doc).toContain(`](${path})`);
      expect(() => readFileSync(new URL(path, docUrl))).not.toThrow();
    }
    expect(doc).toContain('trusted inputs');
    expect(doc).toContain('evidence provenance');
    expect(doc).toContain('reference resolution');
    expect(doc).toContain('runtime integration');
  });
  it('validates the embedded PipelineGuard example with the published schema and parser', () => {
    const content = readFileSync(pipelineGuardDoc, 'utf8');
    const blocks = [...content.matchAll(/^```json\r?\n([\s\S]*?)^```\r?$/gm)];
    expect(blocks).toHaveLength(1);
    const manifest: unknown = JSON.parse(blocks[0]![1]!);
    expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
    expect(AgentManifestV1Schema.parse(manifest)).toStrictEqual(manifest);
  });
  it('points readers to the existing PipelineGuard registration and fusion checks', () => {
    const content = readFileSync(pipelineGuardDoc, 'utf8');
    for (const target of [
      '../../schemas/specialists/agent-pipeline-guard.v1.json',
      '../operations/register-specialists.md',
      '../../packages/core/src/specialist-eligibility.ts',
      '../../packages/core/src/fusion-isolation.ts',
      'pipeline-guard-ci-evidence.md',
    ]) {
      expect(content).toContain(`](${target})`);
      expect(() => readFileSync(new URL(target, pipelineGuardDoc))).not.toThrow();
    }
    expect(content).toMatch(/only.*low.*risk/i);
    expect(content).toMatch(/rejects? mandatory members/i);
    expect(content).toMatch(
      /offline CI evidence projection.*no production adapter or runtime invokes it/i,
    );
    expect(content).toMatch(/runtime integration and evidence mapping.*separate work/i);
  });
  it('validates the documented ResilienceGuard illustration with both validators', () => {
    const document = readFileSync(
      fileURLToPath(
        new URL('../../../docs/architecture/resilienceguard-manifest-example.md', import.meta.url),
      ),
      'utf8',
    );
    const blocks = [...document.matchAll(/```json\n([\s\S]*?)\n```/g)];
    expect(blocks).toHaveLength(1);
    const value: unknown = JSON.parse(blocks[0]![1]!);
    expect(validators.schema(value)).toBe(true);
    expect(validators.runtime(value)).toEqual({ success: true, data: value });
  });
  it('inspects validated entries and does not inspect invalid manifests', () => {
    withInventory((dir) => {
      const name = 'agent-example.v1.json';
      put(dir, name, example);
      const seen: unknown[] = [];
      validateInventory(dir, [name], validators, (filename, value) => seen.push([filename, value]));
      expect(seen).toEqual([[name, example]]);
      put(dir, name, { ...example, unknownField: true });
      expect(() => validateInventory(dir, [name], validators, () => seen.push('invalid'))).toThrow(
        'invalid manifest',
      );
      expect(seen).toHaveLength(1);
    });
  });
  it('validates the documented DocSmith example with the schema and parser', () => {
    const docPath = fileURLToPath(
      new URL('../../../docs/architecture/docsmith-manifest-example.md', import.meta.url),
    );
    const doc = readFileSync(docPath, 'utf8');
    const block = /```json\s*([\s\S]*?)\s*```/.exec(doc);
    expect(block).not.toBeNull();
    const value: unknown = JSON.parse(block![1]!);
    expect(validators.schema(value)).toBe(true);
    expect(validators.runtime(value)).toEqual({ success: true, data: value });
  });
  it('keeps the passive CleanCode example valid and aligned with canonical evidence tiers', () => {
    const illustrative = JSON.parse(
      readFileSync(
        new URL('../../../docs/examples/cleancode-manifest-v1.json', import.meta.url),
        'utf8',
      ),
    );
    const canonical = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-clean-code.v1.json', import.meta.url),
        'utf8',
      ),
    );
    expect(validators.schema(illustrative)).toBe(true);
    expect(AgentManifestV1Schema.safeParse(illustrative).success).toBe(true);
    expect(illustrative.evidenceByTier).toEqual(canonical.evidenceByTier);
    expect(illustrative.scope).toContain('schemas/specialists/agent-clean-code.v1.json');
    expect(illustrative.scope).toContain('platform-controlled ESLint configuration');
    expect(illustrative.scope).toContain('Sonar results imported from customer CI');
  });
  it('discovers and validates every direct illustrative example with the published schema and parser', () => {
    const names = validateInventory(examplesPath, exampleNames, validators);
    expect(names).toContain('agent-dedicated.v1.json');
    expect(names).toContain('agent-fusible.v1.json');
  });
  it('validates and preserves the documented JourneyWise example', () => {
    const document = readFileSync(
      new URL('../../../docs/architecture/journeywise-manifest-example.md', import.meta.url),
      'utf8',
    );
    const blocks = [...document.matchAll(/```json\s*([\s\S]*?)\s*```/g)];
    expect(blocks).toHaveLength(1);
    const value: unknown = JSON.parse(blocks[0]![1]!);
    expect(validators.schema(value)).toBe(true);
    const result = validators.runtime(value);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(value);
  });
  it('inspects each validated example with its filename and unchanged value', () => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      const inspected: unknown[] = [];
      validateInventory(dir, ['agent-example.v1.json'], validators, (name, value) => {
        inspected.push([name, value]);
      });
      expect(inspected).toEqual([['agent-example.v1.json', example]]);
      expect(() =>
        validateInventory(dir, ['agent-example.v1.json'], validators, () => {
          throw new Error('inspection rejected');
        }),
      ).toThrow('inspection rejected');
    });
  });
  it('discovers a newly added third file in deterministic order', () => {
    withInventory((dir) => {
      for (const name of ['agent-z.v1.json', 'agent-a.v1.json', 'agent-new.v1.json'])
        put(dir, name, example);
      expect(
        validateInventory(
          dir,
          ['agent-a.v1.json', 'agent-new.v1.json', 'agent-z.v1.json'],
          validators,
        ),
      ).toEqual(['agent-a.v1.json', 'agent-new.v1.json', 'agent-z.v1.json']);
    });
  });
  it('inspects each validated inventory member while enforcing exact membership', () => {
    withInventory((dir) => {
      put(dir, 'agent-a.v1.json', example);
      const inspected: Array<[string, unknown]> = [];
      const inspect = (name: string, value: unknown) => inspected.push([name, value]);
      expect(validateInventory(dir, ['agent-a.v1.json'], validators, inspect)).toEqual([
        'agent-a.v1.json',
      ]);
      expect(inspected).toEqual([['agent-a.v1.json', example]]);
      expect(() => validateInventory(dir, ['agent-b.v1.json'], validators)).toThrow(
        'agent inventory mismatch',
      );
      put(dir, 'agent-extra.v1.json', example);
      inspected.length = 0;
      expect(() => validateInventory(dir, ['agent-a.v1.json'], validators, inspect)).toThrow(
        'agent inventory mismatch: missing []; unexpected [agent-extra.v1.json]',
      );
      expect(inspected).toEqual([]);
    });
  });
  it('inspects each valid expected manifest after validating the inventory', () => {
    withInventory((dir) => {
      put(dir, 'agent-b.v1.json', example);
      put(dir, 'agent-a.v1.json', example);
      const inspected: Array<[string, unknown]> = [];
      const inspect = (name: string, value: unknown) => inspected.push([name, value]);
      const names = ['agent-b.v1.json', 'agent-a.v1.json'];
      validateInventory(dir, names, validators, inspect);
      expect(inspected).toEqual([
        ['agent-a.v1.json', example],
        ['agent-b.v1.json', example],
      ]);
      inspected.length = 0;
      expect(() => validateInventory(dir, ['agent-a.v1.json'], validators, inspect)).toThrow(
        'agent inventory mismatch',
      );
      expect(inspected).toEqual([]);

      put(dir, 'agent-a.v1.json', {});
      expect(() => validateInventory(dir, names, validators, inspect)).toThrow(
        'agent-a.v1.json: invalid manifest',
      );
      expect(inspected).toEqual([]);
    });
  });
  it('rejects empty inventories and unexpected agent-like names', () => {
    withInventory((dir) => {
      expect(() => validateInventory(dir, ['agent-required.v1.json'], validators)).toThrow(
        'missing [agent-required.v1.json]',
      );
      put(dir, 'agent-invalid.v2.json', example);
      expect(() => validateInventory(dir, ['agent-invalid.v2.json'], validators)).toThrow(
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
      expect(() => validateInventory(dir, [name], validators)).toThrow(
        'unexpected agent inventory entry',
      );
    });
  });
  it('inspects validated examples only after checking exact inventory membership', () => {
    withInventory((dir) => {
      const inspected: unknown[] = [];
      const inspect = (name: string, value: unknown) => inspected.push([name, value]);
      put(dir, 'agent-dedicated.v1.json', example);
      expect(() => validateInventory(dir, exampleNames, validators, inspect)).toThrow(
        'missing [agent-fusible.v1.json]',
      );
      expect(inspected).toEqual([]);
      put(dir, 'agent-fusible.v1.json', example);
      validateInventory(dir, exampleNames, validators, inspect);
      expect(inspected).toEqual(exampleNames.map((name) => [name, example]));
    });
  });
  it('rejects a missing expected example and an unlisted agent manifest', () => {
    withInventory((dir) => {
      put(dir, 'agent-dedicated.v1.json', example);
      put(dir, 'agent-extra.v1.json', example);
      expect(() => validateInventory(dir, exampleNames, validators)).toThrow(
        'agent inventory mismatch: missing [agent-fusible.v1.json]; unexpected [agent-extra.v1.json]',
      );
    });
  });
  it('inspects validated examples while enforcing the expected inventory', () => {
    withInventory((dir) => {
      put(dir, 'agent-a.v1.json', example);
      const inspected: Array<[string, unknown]> = [];
      const inspect = (name: string, value: unknown) => inspected.push([name, value]);
      expect(() => validateInventory(dir, ['agent-b.v1.json'], validators, inspect)).toThrow(
        'missing [agent-b.v1.json]; unexpected [agent-a.v1.json]',
      );
      expect(inspected).toEqual([]);
      expect(() =>
        validateInventory(dir, ['agent-a.v1.json', 'agent-b.v1.json'], validators, inspect),
      ).toThrow('missing [agent-b.v1.json]');
      expect(inspected).toEqual([]);
      expect(validateInventory(dir, ['agent-a.v1.json'], validators, inspect)).toEqual([
        'agent-a.v1.json',
      ]);
      expect(inspected).toEqual([['agent-a.v1.json', example]]);
    });
  });
  it('does not inspect an unexpected replacement for a missing expected manifest', () => {
    withInventory((dir) => {
      put(dir, 'agent-a.v1.json', example);
      put(dir, 'agent-extra.v1.json', example);
      const inspected: string[] = [];
      expect(() =>
        validateInventory(dir, ['agent-a.v1.json', 'agent-b.v1.json'], validators, (name) => {
          inspected.push(name);
        }),
      ).toThrow('missing [agent-b.v1.json]; unexpected [agent-extra.v1.json]');
      expect(inspected).toEqual([]);
    });
  });
  it('inspects validated expected manifests and propagates inspection failures', () => {
    withInventory((dir) => {
      const name = 'agent-example.v1.json';
      put(dir, name, example);
      const inspected: unknown[] = [];
      validateInventory(dir, [name], validators, (filename, value) => {
        inspected.push([filename, value]);
      });
      expect(inspected).toEqual([[name, example]]);
      expect(() =>
        validateInventory(dir, [name], validators, () => {
          throw new Error('inspection rejected manifest');
        }),
      ).toThrow('inspection rejected manifest');
      expect(() => validateInventory(dir, ['agent-other.v1.json'], validators)).toThrow(
        'agent inventory mismatch',
      );
    });
  });
  it('rejects an empty or duplicate expected inventory', () => {
    withInventory((dir) => {
      expect(() => validateInventory(dir, [], validators)).toThrow('invalid expected inventory');
      expect(() =>
        validateInventory(dir, ['agent-a.v1.json', 'agent-a.v1.json'], validators),
      ).toThrow('invalid expected inventory');
    });
  });
  it('inspects validated entries while still enforcing the expected inventory', () => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      const inspected: unknown[] = [];
      expect(
        validateInventory(dir, ['agent-example.v1.json'], validators, (name, value) => {
          inspected.push([name, value]);
        }),
      ).toEqual(['agent-example.v1.json']);
      expect(inspected).toEqual([['agent-example.v1.json', example]]);
      expect(() =>
        validateInventory(dir, ['agent-other.v1.json'], validators, () => {
          throw new Error('unexpected inspection');
        }),
      ).toThrow('agent inventory mismatch');
      put(dir, 'agent-example.v1.json', { ...example, key: undefined });
      expect(() =>
        validateInventory(dir, ['agent-example.v1.json'], validators, () => {
          throw new Error('unexpected inspection');
        }),
      ).toThrow('invalid manifest');
    });
  });
  it.each([
    { expectedNames: ['agent-missing.v1.json'], mismatch: 'one missing and one unexpected name' },
    { expectedNames: exampleNames, mismatch: 'two missing and one unexpected name' },
    {
      expectedNames: ['agent-example.v1.json', 'agent-missing.v1.json'],
      mismatch: 'one missing name',
    },
  ])('does not inspect an inventory with $mismatch', ({ expectedNames }) => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      const inspected: Array<[string, unknown]> = [];
      const inspect = (name: string, value: unknown) => inspected.push([name, value]);
      expect(() => validateInventory(dir, expectedNames, validators, inspect)).toThrow(
        'agent inventory mismatch',
      );
      expect(inspected).toEqual([]);
      expect(validateInventory(dir, ['agent-example.v1.json'], validators, inspect)).toEqual([
        'agent-example.v1.json',
      ]);
      expect(inspected).toEqual([['agent-example.v1.json', example]]);
    });
  });
  it('does not inspect an invalid manifest even when the expected filename is present', () => {
    withInventory((dir) => {
      const name = 'agent-example.v1.json';
      put(dir, name, { ...example, budget: { ...example.budget, maxTurns: 0 } });
      const inspected: unknown[] = [];
      expect(() =>
        validateInventory(dir, [name], validators, (filename, value) => {
          inspected.push([filename, value]);
        }),
      ).toThrow(`${name}: invalid manifest`);
      expect(inspected).toEqual([]);
    });
  });
  it('reports missing inventory members before parsing a present manifest', () => {
    withInventory((dir) => {
      const present = 'agent-dedicated.v1.json';
      writeFileSync(join(dir, present), '{');
      expect(() => validateInventory(dir, exampleNames, validators)).toThrow(
        'agent inventory mismatch: missing [agent-fusible.v1.json]; unexpected []',
      );
      expect(() => validateInventory(dir, [present], validators)).toThrow(
        `${present}: invalid JSON or unreadable file`,
      );
    });
  });
  it('rejects agent-named directories and symlinks', () => {
    withInventory((dir) => {
      mkdirSync(join(dir, 'agent-dir.v1.json'));
      expect(() => validateInventory(dir, ['agent-dir.v1.json'], validators)).toThrow(
        'agent-dir.v1.json: unexpected agent inventory entry',
      );
    });
    withInventory((dir) => {
      put(dir, 'target.json', example);
      symlinkSync('target.json', join(dir, 'agent-link.v1.json'));
      expect(() => validateInventory(dir, ['agent-link.v1.json'], validators)).toThrow(
        'agent-link.v1.json: unexpected agent inventory entry',
      );
    });
  });
  it('reports malformed JSON by filename', () => {
    withInventory((dir) => {
      writeFileSync(join(dir, 'agent-bad.v1.json'), '{');
      expect(() => validateInventory(dir, ['agent-bad.v1.json'], validators)).toThrow(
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
  ])('rejects invalid %s fields before inspection', (_name, value) => {
    withInventory((dir) => {
      put(dir, 'agent-invalid.v1.json', value);
      const inspected: Array<[string, unknown]> = [];
      expect(() =>
        validateInventory(dir, ['agent-invalid.v1.json'], validators, (name, manifest) => {
          inspected.push([name, manifest]);
        }),
      ).toThrow('agent-invalid.v1.json: invalid manifest');
      expect(inspected).toEqual([]);
    });
  });
  it('inspects validated entries in order and does not inspect invalid manifests', () => {
    withInventory((dir) => {
      put(dir, 'agent-b.v1.json', example);
      put(dir, 'agent-a.v1.json', example);
      const seen: Array<[string, unknown]> = [];
      validateInventory(dir, ['agent-b.v1.json', 'agent-a.v1.json'], validators, (name, value) => {
        seen.push([name, value]);
      });
      expect(seen).toEqual([
        ['agent-a.v1.json', example],
        ['agent-b.v1.json', example],
      ]);
      put(dir, 'agent-a.v1.json', {});
      expect(() =>
        validateInventory(dir, ['agent-a.v1.json', 'agent-b.v1.json'], validators, () => {
          throw new Error('inspected invalid manifest');
        }),
      ).toThrow('agent-a.v1.json: invalid manifest');
    });
  });
  it('inspects each validated inventory entry with its original name and value', () => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      const inspected: Array<[string, unknown]> = [];
      validateInventory(dir, ['agent-example.v1.json'], validators, (name, value) => {
        inspected.push([name, value]);
      });
      expect(inspected).toEqual([['agent-example.v1.json', example]]);
    });
  });
  it('rejects schema/parser disagreement and a changed runtime result', () => {
    withInventory((dir) => {
      put(dir, 'agent-example.v1.json', example);
      expect(() =>
        validateInventory(dir, ['agent-example.v1.json'], { ...validators, schema: () => false }),
      ).toThrow('schema/runtime disagreement');
      expect(() =>
        validateInventory(dir, ['agent-example.v1.json'], {
          ...validators,
          runtime: () => ({ success: true, data: {} }),
        }),
      ).toThrow('runtime changed manifest');
    });
  });
});

it.each([
  { name: 'LF', lineEnding: '\n' },
  { name: 'CRLF', lineEnding: '\r\n' },
])(
  'validates the embedded SignalWatch example with $name and matches canonical evidence tiers',
  ({ lineEnding }) => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/signalwatch-manifest-example.md', import.meta.url),
      'utf8',
    ).replace(/\r?\n/g, lineEnding);
    const normalizedDoc = doc.replaceAll('\r\n', '\n');
    const json = /^```json\n([\s\S]+?)^```$/m.exec(normalizedDoc)?.[1];
    if (json === undefined) throw new Error('SignalWatch example is missing its JSON block');
    const manifest: unknown = JSON.parse(json);
    const canonical = AgentManifestV1Schema.parse(
      JSON.parse(
        readFileSync(
          new URL('../../../schemas/specialists/agent-signal-watch.v1.json', import.meta.url),
          'utf8',
        ),
      ),
    );

    expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
    expect(AgentManifestV1Schema.safeParse(manifest)).toEqual({ success: true, data: manifest });
    expect(manifest).toHaveProperty('evidenceByTier', canonical.evidenceByTier);
  },
);
