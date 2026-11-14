import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  AGENT_MANIFEST_V1_JSON_SCHEMA,
  AgentManifestSchema,
  AgentManifestV1Schema,
} from '../src/agent.js';

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'));
}

const dedicated = AgentManifestV1Schema.parse(readJson('schemas/examples/agent-dedicated.v1.json'));
const validate = new Ajv2020({ strict: true }).compile(AGENT_MANIFEST_V1_JSON_SCHEMA);

describe('replacement agent manifest contract v1', () => {
  it.each([64, 65])(
    'bounds agent and nested reference versions at 64 characters (%i)',
    (length) => {
      const version = `${'1'.repeat(length - 4)}.0.0`;
      for (const input of [
        { ...dedicated, version },
        { ...dedicated, rubricRef: { ...dedicated.rubricRef, version } },
      ]) {
        expect(AgentManifestV1Schema.safeParse(input).success).toBe(length === 64);
        expect(validate(input)).toBe(length === 64);
      }
    },
  );

  it.each([100, 101])('bounds severity rule count at 100 (%i)', (count) => {
    const severityMap = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`rule-${i}`, 'high']),
    );
    const input = { ...dedicated, severityMap };
    expect(AgentManifestV1Schema.safeParse(input).success).toBe(count === 100);
    expect(validate(input)).toBe(count === 100);
  });
  it('publishes the JSON Schema generated from the runtime validator', () => {
    expect(readJson('schemas/agent-manifest.v1.schema.json')).toEqual(
      AGENT_MANIFEST_V1_JSON_SCHEMA,
    );
  });

  it.each(['agent-dedicated.v1.json', 'agent-fusible.v1.json'])(
    'accepts published example %s without dropping fields',
    (filename) => {
      const example = readJson(`schemas/examples/${filename}`);
      expect(AgentManifestV1Schema.parse(example)).toEqual(example);
    },
  );

  it.each(['c', 'r', 'go', 'rust', 'typescript', 'c++', 'c#', 'f#', 'objective-c'])(
    'preserves the language identifier %s',
    (language) => {
      const input = {
        ...dedicated,
        applicability: { ...dedicated.applicability, languages: [language] },
      };
      expect(AgentManifestV1Schema.parse(input)).toEqual(input);
    },
  );

  it.each(['', 'C', ' c', 'c ', 'c/r', '../c', 'c\n', 'a'.repeat(65)])(
    'rejects malformed language identifier %j',
    (language) => {
      const input = {
        ...dedicated,
        applicability: { ...dedicated.applicability, languages: [language] },
      };
      expect(AgentManifestV1Schema.safeParse(input).success).toBe(false);
    },
  );

  it('retains the two-character minimum for manifest and reference keys', () => {
    expect(AgentManifestV1Schema.safeParse({ ...dedicated, key: 'c' }).success).toBe(false);
    expect(
      AgentManifestV1Schema.safeParse({ ...dedicated, rubricRef: { key: 'r', version: '1.0.0' } })
        .success,
    ).toBe(false);
  });

  it('retains namespaced tool rule identifiers in severity mappings', () => {
    const input = { ...dedicated, severityMap: { 'security/no-eval': 'blocker' } };
    expect(AgentManifestV1Schema.parse(input)).toEqual(input);
  });

  it.each(['"high"', '"not-a-severity"', 'false'])(
    'rejects a JSON-parsed reserved rule key with value %s before record parsing',
    (value) => {
      const severityMap: unknown = JSON.parse(`{"__proto__":${value},"security/no-eval":"high"}`);
      expect(AgentManifestV1Schema.safeParse({ ...dedicated, severityMap }).success).toBe(false);
    },
  );

  it.each([
    { schemaVersion: 2 },
    { key: '../unsafe' },
    { scope: '   ' },
    { version: 'latest' },
    { applicability: { ...dedicated.applicability, typo: true } },
    { evidenceByTier: { '0': [], '1': [], '3': [] } },
    { rubricRef: { key: 'example-rubric' } },
    { interviewRubricRef: { key: 'example-rubric', version: 'latest' } },
    { budget: { ...dedicated.budget, maxTurns: 0 } },
    { budget: { ...dedicated.budget, maxTurns: 1.5 } },
    { budget: { ...dedicated.budget, timeoutMs: 3_600_001 } },
    { budget: { ...dedicated.budget, maxInputTokens: Infinity } },
    { fusion: { eligible: true, attribution: 'group' } },
    { workflowRef: { key: 'example-workflow' } },
    { outputs: [] },
    { severityMap: { '   ': 'high' } },
    { typo: true },
  ])('rejects invalid or ambiguous fields: %j', (override) => {
    expect(AgentManifestV1Schema.safeParse({ ...dedicated, ...override }).success).toBe(false);
  });

  it.each(['rubricRef', 'budget', 'fusion', 'interviewRubricRef', 'evidenceByTier'])(
    'requires an explicit %s',
    (field) => {
      const input: Record<string, unknown> = { ...dedicated };
      delete input[field];
      expect(AgentManifestV1Schema.safeParse(input).success).toBe(false);
    },
  );

  it('preserves the legacy manifest used by the existing mock pipeline', () => {
    const legacy = {
      key: 'mock-reviewer',
      name: 'Mock Reviewer',
      version: '1.0.0',
      disciplines: ['correctness'],
      appliesTo: ['**/*.ts'],
      evidenceLevels: ['static_tool'],
      severityMap: { 'security/no-eval': 'blocker' },
      budgetWeight: 1,
    };
    expect(AgentManifestSchema.parse(legacy)).toEqual(legacy);
    expect(AgentManifestV1Schema.safeParse(legacy).success).toBe(false);
  });
});
