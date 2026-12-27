import { describe, expect, it } from 'vitest';
import { assessHpaBaseline } from '../src/hpa-baseline.js';

const headSha = 'a'.repeat(40);
const hpa = (spec: Record<string, unknown>) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  spec,
});
const target = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' };
const assess = (manifest: unknown) =>
  assessHpaBaseline({ headSha, changes: [{ file: 'deploy/hpa.yaml', line: 4, manifest }] });

describe('offline HPA baseline', () => {
  it('accepts explicit ordinary bounds while retaining unknown target details', () => {
    const result = assess(hpa({ scaleTargetRef: target, minReplicas: 1, maxReplicas: 5 }));
    expect(result.observations.map((o) => o.code)).toEqual(['target-unverified']);
    expect(result.observations[0]).toMatchObject({
      headSha,
      file: 'deploy/hpa.yaml',
      line: 4,
      evidenceLevel: 'model_inferred',
    });
  });

  it('preserves unknown zero eligibility', () => {
    const result = assess(hpa({ scaleTargetRef: target, minReplicas: 0, maxReplicas: 5 }));
    expect(result.observations.map((o) => o.code)).toContain('scale-to-zero-unknown');
    expect(result.observations.map((o) => o.code)).not.toContain('invalid-min');
  });

  it('treats a null minimum as unset and dependent on defaulting', () => {
    const observations = assess(
      hpa({ scaleTargetRef: target, minReplicas: null, maxReplicas: 5 }),
    ).observations;
    expect(observations.map((o) => o.code)).toEqual(['target-unverified', 'min-omitted']);
    expect(observations[1]?.explanation).toContain('unset');
  });

  it('preserves distinct supplied paths and validates their original lengths', () => {
    const manifest = hpa({ scaleTargetRef: target, minReplicas: 6, maxReplicas: 5 });
    const observations = assessHpaBaseline({
      headSha,
      changes: [
        { file: ' hpa.yaml', manifest },
        { file: 'hpa.yaml', manifest },
      ],
    }).observations.filter((o) => o.code === 'inverted-bounds');
    expect(observations.map((o) => o.file)).toEqual([' hpa.yaml', 'hpa.yaml']);
    expect(() => assessHpaBaseline({ headSha, changes: [{ file: '  ', manifest }] })).toThrow();
    expect(() =>
      assessHpaBaseline({ headSha, changes: [{ file: ` ${'x'.repeat(1024)}`, manifest }] }),
    ).toThrow();
  });

  it('reports negative and non-integer counts and inverted explicit bounds', () => {
    expect(
      assess(hpa({ scaleTargetRef: target, minReplicas: -1, maxReplicas: -2 })).observations.map(
        (o) => o.code,
      ),
    ).toEqual(expect.arrayContaining(['invalid-min', 'invalid-max']));
    expect(
      assess(hpa({ scaleTargetRef: target, minReplicas: 1.5, maxReplicas: '3' })).observations.map(
        (o) => o.code,
      ),
    ).toEqual(expect.arrayContaining(['invalid-min', 'invalid-max']));
    expect(
      assess(hpa({ scaleTargetRef: target, minReplicas: 6, maxReplicas: 5 })).observations.map(
        (o) => o.code,
      ),
    ).toContain('inverted-bounds');
  });

  it('reports missing target identity and omitted values without assuming defaults', () => {
    const result = assess(hpa({}));
    expect(result.observations.map((o) => o.code)).toEqual(
      expect.arrayContaining(['invalid-target', 'min-omitted', 'max-omitted']),
    );
    expect(
      assess(hpa({ scaleTargetRef: { ...target, name: ' ' }, maxReplicas: 1 })).observations.map(
        (o) => o.code,
      ),
    ).toContain('invalid-target');
  });

  it('ignores unrelated objects and other API versions', () => {
    expect(assess({ apiVersion: 'v1', kind: 'Service' }).observations).toEqual([]);
    expect(assess({ ...hpa({}), apiVersion: 'autoscaling/v1' }).observations).toEqual([]);
  });

  it('rejects invalid scope and oversized batches', () => {
    expect(() => assessHpaBaseline({ headSha: 'bad', changes: [] })).toThrow();
    expect(() =>
      assessHpaBaseline({
        headSha,
        changes: Array.from({ length: 101 }, () => ({ file: 'x', manifest: {} })),
      }),
    ).toThrow();
  });
});
