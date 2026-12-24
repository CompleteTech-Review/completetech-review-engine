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

// Expected source IDs by tier from the task-by-task replacement inventory.
const taskEvidence = [
  [
    'spec-trace',
    'linked-issues project-fields gherkin-files requirement-trace',
    'business-invariant-test-results',
    '',
  ],
  [
    'arch-guard',
    'dependency-cruiser madge go-list cargo-metadata tree-sitter-import-graph mermaid',
    'archunit',
    '',
  ],
  [
    'clean-code',
    'ruff eslint-platform-config radon jscpd',
    'clippy golangci-lint sonarqube-import sonarcloud-import',
    '',
  ],
  [
    'visual-guard',
    'stylelint design-token-check',
    'storybook-playwright-screenshots pixelmatch chromatic',
    '',
  ],
  [
    'journey-wise',
    'flow-ui-state-review analytics-event-schema',
    'playwright-journey screenshot trace',
    '',
  ],
  [
    'access-first',
    'static-semantics-aria-lint wcag-rule-mapping',
    'axe-core pa11y playwright-keyboard-focus',
    '',
  ],
  [
    'frontend-forge',
    'eslint-framework-plugins',
    'typescript-compiler vitest-testing-library jest-testing-library framework-build',
    '',
  ],
  ['api-shield', 'spectral openapi-diff', 'schemathesis pact newman', ''],
  ['data-guard', 'sqlfluff migration-diff', 'temporary-database-migration explain pgtap', ''],
  [
    'threat-sentinel',
    'semgrep gitleaks threat-model-template',
    'codeql code-scanning-alerts owasp-zap',
    '',
  ],
  [
    'trust-keeper',
    'opa-rego asvs-mapping presidio-text',
    'oauth-oidc-harness cross-tenant-api-tests',
    '',
  ],
  [
    'perf-lens',
    'complexity-review data-access-pattern-review',
    'k6 lighthouse-ci hyperfine criterion-rs jmh profiler',
    '',
  ],
  [
    'scale-architect',
    'hpa-manifest-validation queue-config-review cache-config-review',
    'k6-stress toxiproxy broker-diagnostics',
    '',
  ],
  [
    'resilience-guard',
    'retry-policy-validator error-taxonomy-validator',
    'toxiproxy chaos-mesh litmus fault-hook-tests',
    '',
  ],
  [
    'race-watch',
    'shared-state-review locking-review',
    'go-race-detector thread-sanitizer loom jcstress',
    '',
  ],
  [
    'test-pilot',
    'changed-code-test-mapping check-run-results',
    'test-runs coverage hypothesis fast-check stryker',
    '',
  ],
  [
    'platform-scout',
    'browserslist caniuse-lite',
    'playwright-browser-projects actions-matrix-builds emulators browserstack sauce-labs',
    '',
  ],
  [
    'pipeline-guard',
    'actionlint zizmor hadolint actions-run-history',
    'disposable-deployment-smoke-tests',
    '',
  ],
  [
    'infra-sentry',
    'tflint checkov trivy-config kubeconform helm-lint helm-template conftest',
    'terraform-validate terraform-plan opentofu-validate opentofu-plan',
    '',
  ],
  [
    'signal-watch',
    'promtool structured-log-schema-validation',
    'telemetry-integration-tests grafana-comparison prometheus-comparison',
    '',
  ],
  [
    'supply-shield',
    'osv-scanner dependency-review-api trivy-filesystem syft',
    'cosign-verification built-image-scan',
    '',
  ],
  [
    'data-steward',
    'data-classification-rules retention-deletion-review dbt-project-parser',
    'great-expectations pandera dbt-tests retention-harness',
    '',
  ],
  [
    'doc-smith',
    'vale markdownlint internal-link-check',
    'external-link-check typedoc-build sphinx-build example-tests',
    '',
  ],
  [
    'locale-guard',
    'formatjs-validation i18next-validation icu-messageformat cldr-data hardcoded-string-detection',
    'playwright-pseudolocalization playwright-rtl-tests',
    '',
  ],
  [
    'policy-audit',
    'scancode reuse spdx-normalization opa-control-mapping',
    'ci-sbom-report ci-license-report',
    '',
  ],
  [
    'model-guard',
    'prompt-template-diff output-schema-check token-cost-estimate',
    'promptfoo deepeval garak',
    '',
  ],
  [
    'cost-wise',
    'infracost-platform-proxy model-token-cost-estimator',
    'opencost read-only-cloud-billing resource-profiler',
    '',
  ],
  [
    'release-guard',
    'oasdiff buf-breaking changesets-check semantic-release-check export-surface-diff',
    'cargo-semver-checks migration-compatibility-tests',
    '',
  ],
  [
    'recovery-guard',
    'restic-config-review borg-config-review pgbackrest-config-review velero-config-review',
    'isolated-restore-drill rpo-rto-measurements',
    '',
  ],
  [
    'ship-ready',
    'checks-api rulesets-api findings-database policy-engine',
    'artifact-provenance',
    'deployment-health-api',
  ],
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

  it('checks every declared evidence source against the task inventory by tier', () => {
    expect(taskEvidence.map(([key]) => key).sort()).toEqual(
      AGENT_CATALOG.map(({ key }) => key).sort(),
    );
    for (const [key, baseline, enhanced, runtime] of taskEvidence) {
      const declaration = load(key);
      for (const [level, expected] of [
        ['0', baseline],
        ['1', enhanced],
        ['2', runtime],
      ] as const) {
        expect([...declaration.evidenceByTier[level]].sort(), key).toEqual(
          expected === '' ? [] : expected.split(' ').sort(),
        );
      }
    }
    expect(load('model-guard').scope).toContain('requires customer keys');
  });

  it('recognizes scope-specific documentation and configuration changes', () => {
    for (const [key, path] of [
      ['arch-guard', 'docs/architecture.md'],
      ['visual-guard', 'styles/design-tokens.yaml'],
      ['journey-wise', 'analytics/event-schema.yaml'],
      ['frontend-forge', 'tsconfig.json'],
    ] as const) {
      expect(selectSpecialistCandidates([load(key)], [path]), path).toContain(key);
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
