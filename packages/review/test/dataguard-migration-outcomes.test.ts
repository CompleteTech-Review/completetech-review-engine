import { describe, expect, it } from 'vitest';
import { assessDataGuardMigrationOutcomes } from '@ctr/review';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const step = {
  stepKey: 'check-1',
  name: 'verify constraint',
  outcome: 'reproduced-failure' as const,
  findingIds: [finding.id],
  evidenceRef: 'artifact-1',
};
const assess = (migrations: unknown[], overrides: Record<string, unknown> = {}) =>
  assessDataGuardMigrationOutcomes({
    scope,
    finding,
    complete: true,
    migrations: migrations.map((migration) => ({ ...scope, ...(migration as object) })),
    ...overrides,
  });

describe('DataGuard temporary migration outcomes', () => {
  it('keeps repeated step names distinct across migration identities', () => {
    const result = assess([
      { migrationId: '001_create', steps: [step] },
      {
        migrationId: '002_alter',
        steps: [{ ...step, stepKey: 'check-1', evidenceRef: 'artifact-2' }],
      },
    ]);
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['artifact-1', 'artifact-2'],
    });
  });

  it('rejects a different repository, installation, or head', () => {
    for (const changedScope of [
      { ...scope, repositoryId: 12 },
      { ...scope, installationId: 8 },
      { ...scope, headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        assess([{ migrationId: '001_create', steps: [step] }], {
          migrations: [{ ...changedScope, migrationId: '001_create', steps: [step] }],
        }),
      ).toThrow();
    }
    expect(() =>
      assess([{ migrationId: '001_create', steps: [] }], {
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
  });

  it('does not attach an unlinked failure to the finding', () => {
    const result = assess([
      { migrationId: '001_create', steps: [{ ...step, findingIds: ['another-finding'] }] },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
  });

  it('preserves availability for unlinked steps without elevating their evidence', () => {
    const result = assess([{ migrationId: '001_create', steps: [{ ...step, findingIds: [] }] }], {
      complete: false,
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
    expect(result.card).toContain('snapshot is incomplete');
  });

  it('assesses large snapshots without expanding unrelated finding links', () => {
    const migrations = Array.from({ length: 2 }, (_, migrationIndex) => ({
      migrationId: `migration-${migrationIndex}`,
      steps: Array.from({ length: 501 }, (_, stepIndex) => ({
        ...step,
        stepKey: `step-${stepIndex}`,
        findingIds: [`other-finding-${stepIndex}`],
      })),
    }));
    const result = assess(migrations);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
  });

  it('rejects more matching records than the downstream assessor supports', () => {
    const migrations = Array.from({ length: 2 }, (_, migrationIndex) => ({
      migrationId: `migration-${migrationIndex}`,
      steps: Array.from({ length: migrationIndex === 0 ? 1000 : 1 }, (_, index) => ({
        ...step,
        stepKey: `step-${index}`,
      })),
    }));
    expect(() => assess(migrations)).toThrow(
      'DataGuard migration evidence exceeds 1000 matching records',
    );
  });

  it('rejects ambiguous step keys within one migration', () => {
    expect(() =>
      assess([{ migrationId: '001_create', steps: [step, { ...step, name: 'different label' }] }]),
    ).toThrow('Ambiguous DataGuard migration step key');
  });

  it('does not elevate passing, setup-failed, skipped, or inconclusive steps', () => {
    for (const outcome of ['passed', 'setup-failed', 'skipped', 'inconclusive'] as const) {
      const result = assess([
        { migrationId: '001_create', steps: [{ ...step, outcome, evidenceRef: outcome }] },
      ]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('reports absent evidence through the existing assessor', () => {
    const result = assess([]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toContain('No CI evidence is available');
    expect(result.summary).toBe(result.card);
  });

  it('keeps temporary migration reproduction at test level', () => {
    const result = assess([{ migrationId: '001_create', steps: [step] }]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceLevel).not.toBe('runtime_verified');
  });
});
