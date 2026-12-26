import { describe, expect, it } from 'vitest';
import {
  projectWorkflowArtifactMetadata,
  normalizeCheckAnnotations,
  reconcileCheckAnnotations,
  ingestCheckAnnotations,
} from '../src/index.js';

describe('projectWorkflowArtifactMetadata', () => {
  const artifacts = [
    { name: 'unit-results', sizeInBytes: 128 },
    { name: 'coverage-report', sizeInBytes: 2048 },
  ];
  const limits = { maxArtifacts: 2, maxSizeInBytes: 2048 };

  it('preserves both metadata and check annotation exports', () => {
    expect(projectWorkflowArtifactMetadata).toBeTypeOf('function');
    expect(normalizeCheckAnnotations).toBeTypeOf('function');
    expect(reconcileCheckAnnotations).toBeTypeOf('function');
    expect(ingestCheckAnnotations).toBeTypeOf('function');
  });

  it('projects two supplied artifacts', () => {
    const result = projectWorkflowArtifactMetadata(artifacts, limits);
    expect(result).toEqual(artifacts);
    expect(result[0]).not.toBe(artifacts[0]);
  });

  it('rejects metadata outside the caller bounds', () => {
    expect(() =>
      projectWorkflowArtifactMetadata(artifacts, { ...limits, maxArtifacts: 1 }),
    ).toThrow();
    expect(() =>
      projectWorkflowArtifactMetadata(artifacts, { ...limits, maxSizeInBytes: 2047 }),
    ).toThrow();
    expect(() => projectWorkflowArtifactMetadata([{ name: '', sizeInBytes: 1 }], limits)).toThrow();
    expect(() =>
      projectWorkflowArtifactMetadata([{ name: 'report', sizeInBytes: -1 }], limits),
    ).toThrow();
  });

  it('rejects missing entries at any position', () => {
    const sparse = new Array<(typeof artifacts)[number]>(2);
    sparse[0] = artifacts[0]!;
    expect(() => projectWorkflowArtifactMetadata(sparse, limits)).toThrow(RangeError);
    delete sparse[0];
    sparse[1] = artifacts[1]!;
    expect(() => projectWorkflowArtifactMetadata(sparse, limits)).toThrow(RangeError);
    expect(() =>
      projectWorkflowArtifactMetadata([undefined as unknown as (typeof artifacts)[number]], limits),
    ).toThrow(RangeError);
  });
});
