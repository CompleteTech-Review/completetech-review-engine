import { describe, expect, it } from 'vitest';
import { assessInfraSentryCi } from '../src/infra-validation-diagnostics.js';

const scope = {
  tenantId: 'tenant-a',
  repositoryId: 42,
  installationId: 7,
  tool: 'terraform-validate' as const,
  headSha: 'a'.repeat(40),
};
const diagnostic = {
  identity: 'TF2024',
  severity: 'error' as const,
  module: 'module.network',
  file: 'modules/network/main.tf',
  range: { startLine: 8, startColumn: 3, endLine: 8, endColumn: 18 },
};
const mapping = {
  ...scope,
  identity: diagnostic.identity,
  module: diagnostic.module,
  file: diagnostic.file,
  range: diagnostic.range,
  findingId: 'finding-1',
  reproduction: 'test-reproduced' as const,
  evidenceRef: 'test:run-1',
};
const input = {
  scope,
  finding: { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  collection: 'complete' as const,
  diagnostics: [diagnostic],
  mappings: [mapping],
};

describe('InfraSentry validation diagnostics', () => {
  it('raises only when a diagnostic exactly matches an independent reproduced test mapping', () => {
    expect(assessInfraSentryCi(input).evidenceLevel).toBe('test_reproduced');
    expect(
      assessInfraSentryCi({ ...input, mappings: [{ ...mapping, reproduction: 'unreproduced' }] })
        .evidenceLevel,
    ).toBe('static_tool');
    expect(
      assessInfraSentryCi({ ...input, diagnostics: [{ ...diagnostic, severity: 'warning' }] })
        .evidenceLevel,
    ).toBe('static_tool');
  });

  it('matches module and location as well as diagnostic identity', () => {
    for (const change of [
      { module: 'module.other' },
      { file: 'modules/other/main.tf' },
      { range: { ...diagnostic.range, startLine: 9, endLine: 9 } },
      { identity: 'TF9999' },
    ]) {
      const result = assessInfraSentryCi({ ...input, diagnostics: [{ ...diagnostic, ...change }] });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('does not cross-match a repeated path in another module', () => {
    const second = { ...diagnostic, module: 'module.database' };
    expect(
      assessInfraSentryCi({ ...input, diagnostics: [diagnostic, second] }).evidenceRefs,
    ).toEqual(['test:run-1']);
    expect(
      assessInfraSentryCi({ ...input, diagnostics: [second], mappings: [mapping] }).evidenceRefs,
    ).toEqual([]);
  });

  it('rejects mappings for a different tenant, repository, installation, tool, or stale head', () => {
    for (const change of [
      { tenantId: 'tenant-b' },
      { repositoryId: 43 },
      { installationId: 8 },
      { tool: 'opentofu-validate' },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        assessInfraSentryCi({ ...input, mappings: [{ ...mapping, ...change }] }),
      ).toThrow();
    }
  });

  it('keeps warning-only and failed validator outcomes distinct from a finding reproduction', () => {
    const warning = { ...diagnostic, severity: 'warning' as const };
    expect(assessInfraSentryCi({ ...input, diagnostics: [warning] })).toMatchObject({
      evidenceLevel: 'static_tool',
      collection: 'complete',
      diagnosticCounts: { errors: 0, warnings: 1 },
    });
    expect(assessInfraSentryCi({ ...input, collection: 'failed', diagnostics: [] })).toMatchObject({
      evidenceLevel: 'static_tool',
      diagnosticCounts: { errors: 0, warnings: 0 },
    });
  });

  it('never treats validation as runtime evidence and preserves a stronger existing level', () => {
    expect(assessInfraSentryCi(input).evidenceLevel).not.toBe('runtime_verified');
    expect(
      assessInfraSentryCi({
        ...input,
        finding: { ...input.finding, evidenceLevel: 'runtime_verified' },
      }).evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('rejects uncontracted payload fields without echoing their contents', () => {
    const secret = 'do-not-echo-this-value';
    const bad = { ...input, diagnostics: [{ ...diagnostic, sourceExcerpt: secret }] };
    let message = '';
    try {
      assessInfraSentryCi(bad);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain(secret);
    expect(message).not.toContain('sourceExcerpt');
    expect(() =>
      assessInfraSentryCi({ ...input, diagnostics: [{ ...diagnostic, variableValue: secret }] }),
    ).toThrow();
    expect(() => assessInfraSentryCi({ ...input, rawPayload: secret })).toThrow();
  });
});
