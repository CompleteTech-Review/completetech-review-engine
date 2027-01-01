import { describe, expect, it } from 'vitest';
import {
  compareHelmPodTerminationHookFit,
  type HelmTerminationHookContainer,
  type HelmTerminationHookDocument,
  type HelmTerminationHookRender,
} from '../src/helm-pod-termination-hook-fit.js';

const container = (name: string, preStop?: unknown): HelmTerminationHookContainer => ({
  name,
  ...(preStop === undefined ? {} : { preStop }),
});
const doc = (
  containers: readonly HelmTerminationHookContainer[],
  options: { index?: number; name?: string; namespace?: string; grace?: unknown } = {},
): HelmTerminationHookDocument => ({
  documentIndex: options.index ?? 0,
  workload: {
    kind: 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    ...(options.grace === undefined ? {} : { terminationGracePeriodSeconds: options.grace }),
    containers,
  },
});
const render = (
  documents: readonly HelmTerminationHookDocument[],
  completeness: HelmTerminationHookRender['completeness'] = 'complete',
): HelmTerminationHookRender => ({
  completeness,
  templates: [{ path: 'templates/deployment.yaml', documents }],
});
const sleep = (duration: string): unknown => ({ exec: { command: ['sleep', duration] } });

describe('Helm pod termination hook fit', () => {
  it('reports equality and excess separately when a grace period is shortened', () => {
    const result = compareHelmPodTerminationHookFit({
      before: render([doc([container('app', sleep('30s'))], { grace: 60 })]),
      after: render([doc([container('app', sleep('30s'))], { grace: 30 })]),
    });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.observations[0]?.comparison).toBe('equal');
    expect(result.findings).toMatchObject([
      { code: 'prestop-sleep-equals-grace', sleepSeconds: '30', graceSeconds: '30' },
    ]);

    const excess = compareHelmPodTerminationHookFit({
      before: render([doc([container('app', sleep('30'))], { grace: 60 })]),
      after: render([doc([container('app', sleep('31'))], { grace: 30 })]),
    });
    expect(excess.findings).toMatchObject([
      { code: 'prestop-sleep-exceeds-grace', sleepSeconds: '31', graceSeconds: '30' },
    ]);
  });

  it('evaluates concurrent containers separately and isolates namespaces', () => {
    const before = render([
      doc([container('main', sleep('1m')), container('sidecar', sleep('20s'))], {
        grace: 61,
        namespace: 'one',
      }),
      doc([container('main', sleep('1m'))], { grace: 60, namespace: 'two', index: 1 }),
    ]);
    const after = render([
      doc([container('main', sleep('1m')), container('sidecar', sleep('21s'))], {
        grace: 60,
        namespace: 'one',
      }),
      doc([container('main', sleep('59s'))], { grace: 60, namespace: 'two', index: 1 }),
    ]);
    const result = compareHelmPodTerminationHookFit({ before, after });
    expect(result.observations).toHaveLength(3);
    expect(result.findings).toMatchObject([
      { workload: { namespace: 'one' }, container: 'main', code: 'prestop-sleep-equals-grace' },
    ]);
  });

  it('reports a new case after the margin disappears and does not repeat existing cases', () => {
    const baseline = render([doc([container('app', sleep('30'))], { grace: 30 })]);
    const safe = render([doc([container('app', sleep('30'))], { grace: 31 })]);
    expect(compareHelmPodTerminationHookFit({ before: baseline, after: safe }).findings).toEqual(
      [],
    );
    expect(
      compareHelmPodTerminationHookFit({ before: baseline, after: baseline }).findings,
    ).toEqual([]);
    expect(
      compareHelmPodTerminationHookFit({ before: safe, after: baseline }).findings,
    ).toHaveLength(1);
  });

  it('accepts zero values and normalizes supported units', () => {
    const zero = compareHelmPodTerminationHookFit({
      before: render([doc([container('app', sleep('0'))], { grace: 1 })]),
      after: render([doc([container('app', sleep('0s'))], { grace: 0 })]),
    });
    expect(zero.observations[0]).toMatchObject({
      comparison: 'equal',
      after: { sleepSeconds: '0', graceSeconds: '0' },
    });
    expect(zero.findings[0]?.code).toBe('prestop-sleep-equals-grace');

    const minutes = compareHelmPodTerminationHookFit({
      before: render([doc([container('app', sleep('1m'))], { grace: 61 })]),
      after: render([doc([container('app', sleep('1.5s'))], { grace: 2 })]),
    });
    expect(minutes.observations[0]?.comparison).toBe('within-grace');
    expect(minutes.observations[0]?.after.sleepSeconds).toBe('1.5');
  });

  it('leaves unspecified grace, arbitrary handlers, invalid units, and partial renders unassessed', () => {
    const full = render([
      doc([container('unspecified', sleep('10s'))]),
      doc([container('arbitrary', { exec: { command: ['sh', '-c', 'sleep 10'] } })], {
        grace: 20,
        index: 1,
      }),
      doc([container('bad-unit', sleep('10fortnights'))], { grace: 20, index: 2 }),
    ]);
    const result = compareHelmPodTerminationHookFit({ before: full, after: full });
    expect(result.findings).toEqual([]);
    expect(result.observations.map(({ comparison }) => comparison)).toEqual([
      'unassessed',
      'malformed',
      'unspecified',
    ]);
    expect(
      compareHelmPodTerminationHookFit({
        before: full,
        after: render([], 'incomplete'),
      }),
    ).toMatchObject({
      observations: [],
      findings: [],
      diagnostics: [{ code: 'render-unavailable' }],
    });
  });

  it('rejects invalid grace values and ambiguous bounded identities', () => {
    const badGrace = render([doc([container('app', sleep('1'))], { grace: -1 })]);
    expect(
      compareHelmPodTerminationHookFit({ before: badGrace, after: badGrace }).observations[0]
        ?.comparison,
    ).toBe('malformed');
    const duplicate = render([
      doc([container('app', sleep('1'))], { grace: 2 }),
      doc([container('app', sleep('1'))], { grace: 2, index: 1 }),
    ]);
    expect(() => compareHelmPodTerminationHookFit({ before: duplicate, after: duplicate })).toThrow(
      'invalid normalized input',
    );
  });
});
