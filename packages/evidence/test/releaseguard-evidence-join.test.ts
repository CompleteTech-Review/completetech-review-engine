import { describe, expect, it } from 'vitest';
import type { CargoSemverObservation, CargoSemverReport } from '../src/cargo-semver-evidence.js';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleaseGuardEvidenceJoin } from '../src/releaseguard-evidence-join.js';

const scope = { installationId: 7, repositoryId: 42, headSha: 'a'.repeat(40) };

const junitReport = (
  cases: readonly { name: string; classname: string; path: string; body?: string }[],
  tier: 0 | 1 | 2 = 1,
) => ({
  ...scope,
  report: normalizeJunit(
    Buffer.from(
      `<testsuite>${cases
        .map(
          (item) =>
            `<testcase name="${item.name}" classname="${item.classname}" file="${item.path}">${item.body ?? ''}</testcase>`,
        )
        .join('')}</testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier },
    [],
  ),
});

const cargoReport = (
  observations: readonly CargoSemverObservation[],
  executionOverrides: Partial<CargoSemverReport['execution']> = {},
): CargoSemverReport => ({
  ...scope,
  execution: {
    ...scope,
    tier: 1,
    tool: 'cargo-semver-checks',
    executionId: 'cargo-run-1',
    crateName: 'widget',
    baselineVersion: '1.9.0',
    candidateVersion: '2.0.0',
    ...executionOverrides,
  },
  observations,
});

const widgetConnect = {
  crateName: 'widget',
  crateVersion: '2.0.0',
  publicItem: 'widget::Client::connect',
};

const widgetClose = {
  crateName: 'widget',
  crateVersion: '2.0.0',
  publicItem: 'widget::Client::close',
};

describe('ReleaseGuard joined evidence assessment', () => {
  it('joins both sources by explicit finding ID and preserves matches when source order is reversed', () => {
    const result = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [
        { id: 'finding-a', evidenceLevel: 'model_inferred' },
        { id: 'finding-b', evidenceLevel: 'static_tool' },
      ],
      ci: {
        complete: true,
        reports: [
          junitReport([
            {
              name: 'connect_backcompat',
              classname: 'migration',
              path: 'tests/connect.rs',
              body: '<failure/>',
            },
            {
              name: 'close_backcompat',
              classname: 'migration',
              path: 'tests/close.rs',
              body: '',
            },
          ]),
        ],
        links: [
          {
            findingId: 'finding-b',
            test: { name: 'close_backcompat', classname: 'migration', path: 'tests/close.rs' },
          },
          {
            findingId: 'finding-a',
            test: { name: 'connect_backcompat', classname: 'migration', path: 'tests/connect.rs' },
          },
        ],
      },
      cargo: {
        complete: true,
        reports: [
          cargoReport([
            { ...widgetClose, outcome: 'breaking' },
            { ...widgetConnect, outcome: 'compatible' },
          ]),
        ],
        links: [
          { findingId: 'finding-b', ...widgetClose },
          { findingId: 'finding-a', ...widgetConnect },
        ],
        authorizedLinks: [
          { findingId: 'finding-a', reportIndex: 0, observationIndex: 1 },
          { findingId: 'finding-b', reportIndex: 0, observationIndex: 0 },
        ],
      },
    });

    expect(result.findings).toEqual([
      {
        id: 'finding-a',
        evidenceLevel: 'test_reproduced',
        ci: {
          complete: true,
          linked: true,
          evidenceLevel: 'test_reproduced',
          matches: [{ reportIndex: 0, testIndex: 0 }],
        },
        cargo: {
          complete: true,
          linked: true,
          evidenceLevel: 'model_inferred',
          status: 'passing_check',
          matches: [],
        },
      },
      {
        id: 'finding-b',
        evidenceLevel: 'static_tool',
        ci: {
          complete: true,
          linked: true,
          evidenceLevel: 'static_tool',
          matches: [],
        },
        cargo: {
          complete: true,
          linked: true,
          evidenceLevel: 'static_tool',
          status: 'matching_failure',
          matches: [{ reportIndex: 0, observationIndex: 0 }],
        },
      },
    ]);
    expect(result.sources.ci.complete).toBe(true);
    expect(result.sources.cargo.complete).toBe(true);
    expect(result.card).toContain('ReleaseGuard CI evidence is available.');
    expect(result.card).toContain('matching compatibility failures');
    expect(result.summary).toBe(result.card);
  });

  it('promotes a finding with a failing compatibility test even when Cargo reports the crate compatible', () => {
    const result = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'static_tool' }],
      ci: {
        complete: true,
        reports: [
          junitReport([
            {
              name: 'upgrade_schema',
              classname: 'compat',
              path: 'tests/compat.rs',
              body: '<failure/>',
            },
          ]),
        ],
        links: [
          {
            findingId: 'finding-1',
            test: { name: 'upgrade_schema', classname: 'compat', path: 'tests/compat.rs' },
          },
        ],
      },
      cargo: {
        complete: true,
        reports: [cargoReport([{ ...widgetConnect, outcome: 'compatible' }])],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [{ findingId: 'finding-1', reportIndex: 0, observationIndex: 0 }],
      },
    });

    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.findings[0]?.ci.matches).toEqual([{ reportIndex: 0, testIndex: 0 }]);
    expect(result.findings[0]?.cargo.status).toBe('passing_check');
    expect(result.findings[0]?.cargo.matches).toEqual([]);
  });

  it('preserves runtime_verified and stronger prior levels across both sources', () => {
    const result = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [
        { id: 'finding-runtime', evidenceLevel: 'runtime_verified' },
        { id: 'finding-test', evidenceLevel: 'test_reproduced' },
      ],
      ci: {
        complete: true,
        reports: [
          junitReport([{ name: 'ok_test', classname: 'compat', path: 'tests/ok.rs', body: '' }]),
        ],
        links: [
          {
            findingId: 'finding-runtime',
            test: { name: 'ok_test', classname: 'compat', path: 'tests/ok.rs' },
          },
        ],
      },
      cargo: {
        complete: true,
        reports: [cargoReport([{ ...widgetConnect, outcome: 'breaking' }])],
        links: [
          { findingId: 'finding-runtime', ...widgetConnect },
          { findingId: 'finding-test', ...widgetConnect },
        ],
        authorizedLinks: [
          { findingId: 'finding-runtime', reportIndex: 0, observationIndex: 0 },
          { findingId: 'finding-test', reportIndex: 0, observationIndex: 0 },
        ],
      },
    });

    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
    expect(result.findings[1]?.evidenceLevel).toBe('test_reproduced');
  });

  it('never promotes on duplicate CI tests or ambiguous Cargo observations and rejects duplicate links', () => {
    const ambiguous = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: {
        complete: true,
        reports: [
          junitReport([
            { name: 'dup', classname: 'compat', path: 'tests/dup.rs', body: '<failure/>' },
            { name: 'dup', classname: 'compat', path: 'tests/dup.rs', body: '<failure/>' },
          ]),
        ],
        links: [
          {
            findingId: 'finding-1',
            test: { name: 'dup', classname: 'compat', path: 'tests/dup.rs' },
          },
        ],
      },
      cargo: {
        complete: true,
        reports: [
          cargoReport([
            { ...widgetConnect, outcome: 'breaking' },
            { ...widgetConnect, outcome: 'breaking' },
          ]),
        ],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [
          { findingId: 'finding-1', reportIndex: 0, observationIndex: 0 },
          { findingId: 'finding-1', reportIndex: 0, observationIndex: 1 },
        ],
      },
    });

    expect(ambiguous.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(ambiguous.findings[0]?.ci.matches).toEqual([]);
    expect(ambiguous.findings[0]?.cargo.status).toBe('ambiguous');
    expect(ambiguous.findings[0]?.cargo.matches).toEqual([]);

    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [
          { id: 'dup-id', evidenceLevel: 'model_inferred' },
          { id: 'dup-id', evidenceLevel: 'static_tool' },
        ],
        ci: { complete: true, reports: [], links: [] },
        cargo: { complete: true, reports: [], links: [], authorizedLinks: [] },
      }),
    ).toThrow('invalid_input');

    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
        ci: {
          complete: true,
          reports: [],
          links: [
            { findingId: 'finding-1', test: { name: 'a', classname: 'c', path: 'tests/a.rs' } },
            { findingId: 'finding-1', test: { name: 'b', classname: 'c', path: 'tests/b.rs' } },
          ],
        },
        cargo: { complete: true, reports: [], links: [], authorizedLinks: [] },
      }),
    ).toThrow('invalid_input');

    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
        ci: { complete: true, reports: [], links: [] },
        cargo: {
          complete: true,
          reports: [],
          links: [
            { findingId: 'finding-1', ...widgetConnect },
            { findingId: 'finding-1', ...widgetClose },
          ],
          authorizedLinks: [],
        },
      }),
    ).toThrow('invalid_input');
  });

  it('rejects stale reports from another installation, repository or head SHA even with no links', () => {
    const staleCi = {
      ...junitReport([{ name: 't', classname: 'c', path: 'tests/t.rs', body: '<failure/>' }]),
      headSha: 'b'.repeat(40),
    };
    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
        ci: { complete: true, reports: [staleCi], links: [] },
        cargo: { complete: true, reports: [], links: [], authorizedLinks: [] },
      }),
    ).toThrow('invalid_provenance');

    const staleCargo = {
      ...cargoReport([{ ...widgetConnect, outcome: 'breaking' }]),
      repositoryId: 999,
    };
    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
        ci: { complete: true, reports: [], links: [] },
        cargo: { complete: true, reports: [staleCargo], links: [], authorizedLinks: [] },
      }),
    ).toThrow('invalid_provenance');
  });

  it('distinguishes no evidence from incomplete inventories in card, summary and per-source flags', () => {
    const absent = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: { complete: true, reports: [], links: [] },
      cargo: { complete: true, reports: [], links: [], authorizedLinks: [] },
    });
    expect(absent.card).toBe('No ReleaseGuard CI or Cargo semver evidence is available.');
    expect(absent.summary).toBe(absent.card);
    expect(absent.findings[0]).toEqual({
      id: 'finding-1',
      evidenceLevel: 'model_inferred',
      ci: { complete: true, linked: false, evidenceLevel: 'model_inferred', matches: [] },
      cargo: {
        complete: true,
        linked: false,
        evidenceLevel: 'model_inferred',
        status: 'unlinked',
        matches: [],
      },
    });

    const bothIncomplete = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: {
        complete: false,
        reports: [
          junitReport([{ name: 't', classname: 'c', path: 'tests/t.rs', body: '<failure/>' }]),
        ],
        links: [
          { findingId: 'finding-1', test: { name: 't', classname: 'c', path: 'tests/t.rs' } },
        ],
      },
      cargo: {
        complete: false,
        reports: [cargoReport([{ ...widgetConnect, outcome: 'breaking' }])],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [{ findingId: 'finding-1', reportIndex: 0, observationIndex: 0 }],
        independentlyReproducedFindingIds: ['finding-1'],
      },
    });
    expect(bothIncomplete.card).toBe(
      'ReleaseGuard CI and Cargo semver evidence inventories are incomplete; availability is unknown.',
    );
    expect(bothIncomplete.summary).toBe(bothIncomplete.card);
    expect(bothIncomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(bothIncomplete.findings[0]?.ci.complete).toBe(false);
    expect(bothIncomplete.findings[0]?.ci.matches).toEqual([]);
    expect(bothIncomplete.findings[0]?.cargo.complete).toBe(false);
    expect(bothIncomplete.findings[0]?.cargo.status).toBe('incomplete');
    expect(bothIncomplete.findings[0]?.cargo.matches).toEqual([
      { reportIndex: 0, observationIndex: 0 },
    ]);

    const ciCompleteCargoIncomplete = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: {
        complete: true,
        reports: [
          junitReport([{ name: 't', classname: 'c', path: 'tests/t.rs', body: '<failure/>' }]),
        ],
        links: [
          { findingId: 'finding-1', test: { name: 't', classname: 'c', path: 'tests/t.rs' } },
        ],
      },
      cargo: {
        complete: false,
        reports: [],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [],
      },
    });
    expect(ciCompleteCargoIncomplete.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(ciCompleteCargoIncomplete.sources.ci.complete).toBe(true);
    expect(ciCompleteCargoIncomplete.sources.cargo.complete).toBe(false);
    expect(ciCompleteCargoIncomplete.card).toContain('ReleaseGuard CI evidence is available.');
    expect(ciCompleteCargoIncomplete.card).toContain('incomplete');
    expect(ciCompleteCargoIncomplete.summary).toBe(ciCompleteCargoIncomplete.card);
  });

  it('rejects links targeting unknown finding IDs and never infers links from report text', () => {
    expect(() =>
      evaluateReleaseGuardEvidenceJoin({
        scope,
        findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
        ci: {
          complete: true,
          reports: [],
          links: [
            { findingId: 'unknown', test: { name: 't', classname: 'c', path: 'tests/t.rs' } },
          ],
        },
        cargo: { complete: true, reports: [], links: [], authorizedLinks: [] },
      }),
    ).toThrow('invalid_input');

    const unlinked = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: { complete: true, reports: [], links: [] },
      cargo: {
        complete: true,
        reports: [
          cargoReport([
            {
              ...widgetConnect,
              outcome: 'breaking',
              reportText: 'finding-1 is test_reproduced here',
            },
          ]),
        ],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [],
      },
    });
    expect(unlinked.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(unlinked.findings[0]?.cargo.status).toBe('unrelated_checks');
    expect(unlinked.findings[0]?.cargo.matches).toEqual([]);
  });

  it('does not promote Cargo-only breaking observations without independent reproduction', () => {
    const cargoOnly = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: { complete: true, reports: [], links: [] },
      cargo: {
        complete: true,
        reports: [cargoReport([{ ...widgetConnect, outcome: 'breaking' }])],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [{ findingId: 'finding-1', reportIndex: 0, observationIndex: 0 }],
      },
    });
    expect(cargoOnly.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(cargoOnly.findings[0]?.cargo.status).toBe('matching_failure');
    expect(cargoOnly.findings[0]?.cargo.matches).toEqual([{ reportIndex: 0, observationIndex: 0 }]);

    const reproduced = evaluateReleaseGuardEvidenceJoin({
      scope,
      findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
      ci: { complete: true, reports: [], links: [] },
      cargo: {
        complete: true,
        reports: [cargoReport([{ ...widgetConnect, outcome: 'breaking' }])],
        links: [{ findingId: 'finding-1', ...widgetConnect }],
        authorizedLinks: [{ findingId: 'finding-1', reportIndex: 0, observationIndex: 0 }],
        independentlyReproducedFindingIds: ['finding-1'],
      },
    });
    expect(reproduced.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(reproduced.findings[0]?.cargo.evidenceLevel).toBe('test_reproduced');
  });
});
