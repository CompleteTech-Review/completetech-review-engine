import { describe, expect, it } from 'vitest';
import { projectWorkflowArtifactMetadata } from '../src/workflow-artifact-metadata.js';

describe('projectWorkflowArtifactMetadata', () => {
  const artifacts = [
    { name: 'unit-results', sizeInBytes: 128 },
    { name: 'coverage-report', sizeInBytes: 2048 },
  ];
  const limits = { maxArtifacts: 2, maxSizeInBytes: 2048 };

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
});
