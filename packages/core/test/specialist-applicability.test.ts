import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import { AgentManifestV1Schema } from '../src/agent.js';
import { classifyChangedAreas } from '../src/routing-areas.js';
import { ROUTING_FLOOR_TABLE_V1 } from '../src/routing-floor-table.js';
import { selectSpecialistCandidates } from '../src/specialist-applicability.js';

const directory = fileURLToPath(new URL('../../../schemas/specialists/', import.meta.url));
const load = (key: string) =>
  AgentManifestV1Schema.parse(
    JSON.parse(readFileSync(`${directory}agent-${key}.v1.json`, 'utf8')) as unknown,
  );

// Representative baseline and enhanced sources from each linked manifest task.
const taskEvidence = [
  ['spec-trace', 'linked-issues', 'business-invariant-test-results'],
  ['arch-guard', 'dependency-cruiser', 'archunit'],
  ['clean-code', 'ruff', 'clippy'],
  ['visual-guard', 'stylelint', 'storybook-playwright-screenshots'],
  ['journey-wise', 'flow-ui-state-review', 'playwright-journey'],
  ['access-first', 'static-semantics-aria-lint', 'axe-core'],
  ['frontend-forge', 'eslint-framework-plugins', 'typescript-compiler'],
  ['api-shield', 'spectral', 'schemathesis'],
  ['data-guard', 'sqlfluff', 'temporary-database-migration'],
  ['threat-sentinel', 'semgrep', 'codeql'],
  ['trust-keeper', 'opa-rego', 'cross-tenant-api-tests'],
  ['perf-lens', 'complexity-review', 'k6'],
  ['scale-architect', 'hpa-manifest-validation', 'k6-stress'],
  ['resilience-guard', 'retry-policy-validator', 'toxiproxy'],
  ['race-watch', 'shared-state-review', 'go-race-detector'],
  ['test-pilot', 'changed-code-test-mapping', 'coverage'],
  ['platform-scout', 'browserslist', 'playwright-browser-projects'],
  ['pipeline-guard', 'actionlint', 'disposable-deployment-smoke-tests'],
  ['infra-sentry', 'tflint', 'terraform-plan'],
  ['signal-watch', 'promtool', 'telemetry-integration-tests'],
  ['supply-shield', 'osv-scanner', 'cosign-verification'],
  ['data-steward', 'data-classification-rules', 'retention-harness'],
  ['doc-smith', 'vale', 'example-tests'],
  ['locale-guard', 'formatjs-validation', 'playwright-rtl-tests'],
  ['policy-audit', 'scancode', 'ci-license-report'],
  ['model-guard', 'prompt-template-diff', 'promptfoo'],
  ['cost-wise', 'infracost-platform-proxy', 'opencost'],
  ['release-guard', 'oasdiff', 'cargo-semver-checks'],
  ['recovery-guard', 'restic-config-review', 'isolated-restore-drill'],
  ['ship-ready', 'checks-api', 'artifact-provenance'],
] as const;

describe('specialist declaration boundaries', () => {
  const fixtures = [
    ['spec-trace', 'src/x.ts', 'prompts/x.prompt', true],
    ['arch-guard', 'src/x.ts', 'prompts/x.prompt', false],
    ['clean-code', 'src/x.ts', 'prompts/x.prompt', false],
    ['visual-guard', 'web/a.css', 'prompts/x.prompt', false],
    ['journey-wise', 'web/a.css', 'prompts/x.prompt', false],
    ['access-first', 'web/a.css', 'prompts/x.prompt', false],
    ['frontend-forge', 'web/a.css', 'prompts/x.prompt', false],
    ['api-shield', 'api/a.graphql', 'prompts/x.prompt', false],
    ['data-guard', 'db/a.sql', 'prompts/x.prompt', false],
    ['threat-sentinel', 'src/x.ts', 'prompts/x.prompt', true],
    ['trust-keeper', 'auth/token.ts', 'prompts/x.prompt', false],
    ['perf-lens', 'src/x.ts', 'prompts/x.prompt', false],
    ['scale-architect', 'infra/a.tf', 'prompts/x.prompt', false],
    ['resilience-guard', 'infra/a.tf', 'prompts/x.prompt', false],
    ['race-watch', 'src/x.ts', 'prompts/x.prompt', false],
    ['test-pilot', 'src/x.ts', 'prompts/x.prompt', true],
    ['platform-scout', 'web/a.css', 'prompts/x.prompt', false],
    ['pipeline-guard', '.github/workflows/ci.yml', 'prompts/x.prompt', false],
    ['infra-sentry', 'infra/a.tf', 'prompts/x.prompt', false],
    ['signal-watch', 'monitoring/alerts.yml', 'prompts/x.prompt', false],
    ['supply-shield', 'package.json', 'prompts/x.prompt', false],
    ['data-steward', 'db/a.sql', 'prompts/x.prompt', false],
    ['doc-smith', 'docs/a.md', 'prompts/x.prompt', false],
    ['locale-guard', 'locales/fr.po', 'prompts/x.prompt', false],
    ['policy-audit', 'package.json', 'prompts/x.prompt', false],
    ['model-guard', 'prompts/x.prompt', 'docs/a.md', false],
    ['cost-wise', 'prompts/x.prompt', 'docs/a.md', false],
    ['release-guard', 'package.json', 'prompts/x.prompt', false],
    ['recovery-guard', 'infra/a.tf', 'prompts/x.prompt', false],
    ['ship-ready', 'src/x.ts', 'prompts/x.prompt', true],
  ] as const;

  it('checks positive and negative paths for every discipline', () => {
    expect(fixtures.map(([key]) => key).sort()).toEqual(AGENT_CATALOG.map(({ key }) => key).sort());
    for (const [key, positive, negative, crossCutting] of fixtures) {
      const manifest = load(key);
      expect(manifest.applicability.paths).toEqual(['**/*']);
      expect(manifest.applicability.languages).toEqual([]);
      expect(selectSpecialistCandidates([manifest], [positive]), key).toContain(key);
      expect(selectSpecialistCandidates([manifest], [negative]).includes(key), key).toBe(
        crossCutting,
      );
      if (!crossCutting) expect(manifest.applicability.changeSignals).toContain('general');
    }
  });

  it('includes every table-required agent for paths classified to each area', () => {
    const paths = [
      'prompts/x.prompt',
      'api/x.graphql',
      'auth/token.ts',
      '.github/workflows/ci.yml',
      'settings/app.toml',
      'db/a.sql',
      'package.json',
      'docs/a.md',
      'web/a.css',
      'assets/logo.png',
      'infra/a.tf',
      'locales/fr.po',
      'monitoring/alerts.yml',
      'src/x.ts',
      'tests/a.test.ts',
    ];
    const manifests = AGENT_CATALOG.map(({ key }) => load(key));
    const covered = new Set<string>();
    for (const path of paths) {
      const classification = classifyChangedAreas([path]);
      const selected = selectSpecialistCandidates(manifests, [path]);
      for (const { area } of classification.areas) {
        covered.add(area);
        for (const required of ROUTING_FLOOR_TABLE_V1.rows[area])
          expect(selected, `${area}: ${path}`).toContain(required);
      }
    }
    expect([...covered].sort()).toEqual(Object.keys(ROUTING_FLOOR_TABLE_V1.rows).sort());
  });

  it('fails broad on missing, invalid and unclassified paths and unknown declaration dimensions', () => {
    const manifests = AGENT_CATALOG.map(({ key }) => load(key));
    const all = manifests.map(({ key }) => key).sort();
    for (const paths of [undefined, null, [], ['/absolute'], ['assets/logo.png']]) {
      expect(selectSpecialistCandidates(manifests, paths)).toEqual(all);
    }
    const manifest = load('visual-guard');
    for (const applicability of [
      { ...manifest.applicability, changeSignals: ['unknown'] },
      { ...manifest.applicability, paths: ['web/**'] },
      { ...manifest.applicability, languages: ['typescript'] },
    ]) {
      expect(
        selectSpecialistCandidates([{ ...manifest, applicability }], ['prompts/x.prompt']),
      ).toEqual([manifest.key]);
    }
  });

  it('covers the catalog with the task-specific evidence examples', () => {
    expect(taskEvidence.map(([key]) => key).sort()).toEqual(
      AGENT_CATALOG.map(({ key }) => key).sort(),
    );
    for (const [key, baseline, enhanced] of taskEvidence) {
      const declaration = load(key);
      expect(declaration.evidenceByTier['0'], key).toContain(baseline);
      expect(declaration.evidenceByTier['1'], key).toContain(enhanced);
    }
  });

  it('requires dedicated calls for the three specified disciplines and ShipReady', () => {
    for (const { key } of AGENT_CATALOG) {
      expect(load(key).fusion, key).toEqual({
        eligible: !['data-guard', 'threat-sentinel', 'trust-keeper', 'ship-ready'].includes(key),
        attribution: 'per-agent',
      });
    }
  });

  it('declares ShipReady as a policy workflow with the required baseline inputs', () => {
    const declaration = load('ship-ready');
    expect(declaration.scope).toContain('cannot change it');
    expect(declaration.workflowRef.key).toBe('readiness-policy-workflow');
    expect(declaration.outputs).toEqual(['readiness-summary']);
    expect(declaration.severityMap).toEqual({});
    expect(declaration.evidenceByTier['0']).toEqual([
      'checks-api',
      'rulesets-api',
      'findings-database',
      'policy-engine',
    ]);
    expect(declaration.evidenceByTier['2']).toContain('deployment-health-api');
  });
});
