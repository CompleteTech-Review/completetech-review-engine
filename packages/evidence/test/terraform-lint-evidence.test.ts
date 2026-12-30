import { describe, expect, it } from 'vitest';
import { projectTerraformLintEvidence } from '../src/terraform-lint-evidence.js';

const provenance = { toolName: 'tflint', toolVersion: '0.54.0', tier: 0 as const };
const finding = (ruleId: string, path: string, line: number, message = 'private report text') => ({
  ruleId,
  level: 'warning',
  message: { text: message },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: path },
        region: { startLine: line },
      },
    },
  ],
});
const sarif = (results: ReturnType<typeof finding>[], name = 'tflint', version = '0.54.0') =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name, version } }, results }],
    }),
  );
const inventory = [
  { path: 'infra/live/main.tf', changedRanges: [{ start: 4, end: 6 }] },
  { path: 'infra/modules/a/main.tf', changedRanges: [] },
  { path: 'infra/modules/b/main.tf', changedRanges: [{ start: 10, end: 10 }] },
];

describe('Terraform lint evidence', () => {
  it('projects changed and unchanged locations while preserving distinct same-line rules', () => {
    const result = projectTerraformLintEvidence({
      sarif: sarif([
        finding('terraform_required_providers', 'infra/live/main.tf', 5),
        finding('terraform_naming_convention', 'infra/live/main.tf', 5),
        finding('terraform_unused_declarations', 'infra/modules/a/main.tf', 10),
        finding('terraform_deprecated_interpolation', 'infra/modules/b/main.tf', 10),
      ]),
      provenance,
      inventory,
    });
    expect(
      result.observations.map(({ ruleId, path, startLine, correlation }) => [
        ruleId,
        path,
        startLine,
        correlation,
      ]),
    ).toEqual([
      ['terraform_naming_convention', 'infra/live/main.tf', 5, 'changed'],
      ['terraform_required_providers', 'infra/live/main.tf', 5, 'changed'],
      ['terraform_unused_declarations', 'infra/modules/a/main.tf', 10, 'unchanged'],
      ['terraform_deprecated_interpolation', 'infra/modules/b/main.tf', 10, 'changed'],
    ]);
    expect(result.observations.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private report text');
  });

  it('marks valid out-of-inventory observations uncorrelated without basename matching', () => {
    const result = projectTerraformLintEvidence({
      sarif: sarif([
        finding('rule', 'infra/modules/c/main.tf', 10),
        finding('rule', 'infra/modules/a/main.tf', 10),
      ]),
      provenance,
      inventory,
    });
    expect(result.observations.map((item) => [item.path, item.correlation])).toEqual([
      ['infra/modules/a/main.tf', 'unchanged'],
      ['infra/modules/c/main.tf', 'uncorrelated'],
    ]);
  });

  it('accepts the lowercase TFLint driver and rejects incorrect identity and non Tier 0 provenance', () => {
    expect(
      projectTerraformLintEvidence({ sarif: sarif([]), provenance, inventory }).tool.name,
    ).toBe('tflint');
    for (const [toolName, toolVersion] of [
      ['tflint', '0.55.0'],
      ['TFLint', '0.54.0'],
      ['other', '0.54.0'],
    ]) {
      expect(() =>
        projectTerraformLintEvidence({
          sarif: sarif([], toolName, toolVersion),
          provenance,
          inventory,
        }),
      ).toThrow();
    }
    expect(() =>
      projectTerraformLintEvidence({
        sarif: sarif([]),
        provenance: { ...provenance, tier: 1 },
        inventory,
      }),
    ).toThrow();
  });

  it('rejects TFLint diagnostic runs instead of treating tool errors as lint findings', () => {
    const report = JSON.parse(sarif([]).toString()) as {
      runs: { tool: { driver: { name: string; version: string } }; results: unknown[] }[];
    };
    report.runs.push({
      tool: { driver: { name: 'tflint-errors', version: '0.54.0' } },
      results: [],
    });
    expect(() =>
      projectTerraformLintEvidence({
        sarif: Buffer.from(JSON.stringify(report)),
        provenance,
        inventory,
      }),
    ).toThrow();
  });

  it('rejects malformed SARIF, invalid paths, duplicate inventory files and invalid ranges', () => {
    expect(() =>
      projectTerraformLintEvidence({ sarif: Buffer.from('{'), provenance, inventory }),
    ).toThrow();
    expect(() =>
      projectTerraformLintEvidence({
        sarif: sarif([finding('rule', '../escape.tf', 1)]),
        provenance,
        inventory,
      }),
    ).toThrow();
    for (const badFile of [
      { path: '../escape.tf', changedRanges: [] },
      { path: 'infra/main.tf', changedRanges: [{ start: 0, end: 1 }] },
      { path: 'infra/main.tf', changedRanges: [{ start: 3, end: 2 }] },
    ]) {
      expect(() =>
        projectTerraformLintEvidence({ sarif: sarif([]), provenance, inventory: [badFile] }),
      ).toThrow();
    }
    expect(() =>
      projectTerraformLintEvidence({
        sarif: sarif([]),
        provenance,
        inventory: [inventory[0]!, inventory[0]!],
      }),
    ).toThrow();
  });
});
