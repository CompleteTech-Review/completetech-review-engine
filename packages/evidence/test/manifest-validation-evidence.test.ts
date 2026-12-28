import { describe, expect, it } from 'vitest';
import { projectManifestValidation } from '../src/manifest-validation-evidence.js';

const resource = (documentIndex: number, name: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Pod',
  name,
  namespace: 'demo',
});
const input = () => ({
  inventory: [{ path: 'deploy/pods.yaml', resources: [resource(0, 'one'), resource(1, 'two')] }],
  report: [
    {
      path: 'deploy/pods.yaml',
      ...resource(0, 'one'),
      status: 'valid' as const,
      schemaVersion: '1.30.0',
    },
    {
      path: 'deploy/pods.yaml',
      ...resource(1, 'two'),
      status: 'invalid' as const,
      schemaVersion: '1.30.0',
    },
  ],
});

describe('manifest validation projection', () => {
  it('maps each document separately without returning bodies or provenance from the report', () => {
    const data = input();
    const result = projectManifestValidation({
      ...data,
      report: data.report.map((r) => ({
        ...r,
        body: 'SECRET BODY',
        evidenceLevel: 'runtime_verified',
      })),
    });
    expect(result.resources.map((r) => [r.documentIndex, r.status, r.schemaVersion])).toEqual([
      [0, 'valid', '1.30.0'],
      [1, 'invalid', '1.30.0'],
    ]);
    expect(result.resources.every((r) => r.evidenceLevel === 'static_tool')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/SECRET BODY|runtime_verified/);
  });
  it('keeps skipped and missing schemas distinct and partial coverage unknown', () => {
    const data = input();
    for (const status of ['skipped', 'unsupported-schema'] as const) {
      const result = projectManifestValidation({
        ...data,
        report: [{ path: 'deploy/pods.yaml', ...resource(0, 'one'), status }],
      });
      expect(result.resources.map((r) => r.status)).toEqual([status, 'unknown']);
    }
  });
  it('deduplicates exact entries, reports conflicts, and never attributes unmatched paths or identities', () => {
    const data = input();
    const valid = data.report[0]!;
    const result = projectManifestValidation({
      ...data,
      report: [
        valid,
        valid,
        { ...valid, status: 'invalid' },
        { ...valid, path: 'other.yaml' },
        { ...valid, name: 'other' },
      ],
    });
    expect(result.resources.map((r) => r.status)).toEqual(['conflict', 'unknown']);
    expect(result.resources[0]?.alternatives).toEqual([
      { status: 'invalid', schemaVersion: '1.30.0' },
      { status: 'valid', schemaVersion: '1.30.0' },
    ]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'conflicting-results',
      'unmatched-result',
      'unmatched-result',
    ]);
    expect(
      projectManifestValidation({ ...data, report: [valid, valid] }).resources[0]?.status,
    ).toBe('valid');
  });
  it('is deterministic, rejects invalid and excessive inputs, and does not mutate input', () => {
    const data = input();
    const copy = structuredClone(data);
    expect(projectManifestValidation({ ...data, report: [...data.report].reverse() })).toEqual(
      projectManifestValidation(data),
    );
    expect(data).toEqual(copy);
    expect(() =>
      projectManifestValidation({
        ...data,
        inventory: [{ ...data.inventory[0]!, path: '../escape' }],
      }),
    ).toThrow();
    expect(() =>
      projectManifestValidation({ ...data, report: Array(10001).fill(data.report[0]) }),
    ).toThrow();
    expect(() =>
      projectManifestValidation({
        ...data,
        inventory: [{ ...data.inventory[0]!, resources: [resource(0, 'one'), resource(0, 'two')] }],
      }),
    ).toThrow();
    expect(() =>
      projectManifestValidation({
        ...data,
        report: [{ ...data.report[0]!, status: 'failed' as never }],
      }),
    ).toThrow();
  });
});
