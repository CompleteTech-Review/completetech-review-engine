import { describe, expect, it } from 'vitest';
import { findHelmContainerPortReferenceRegressions } from '../src/helm-container-port-references.js';
import type { HelmLifecycleDocument } from '../src/helm-container-port-references.js';

const document = (options: {
  namespace?: string;
  containerName?: string;
  portName?: string;
  hookPort?: string | number;
  action?: 'httpGet' | 'tcpSocket' | 'exec';
  documentIndex?: number;
}): HelmLifecycleDocument => {
  const action = options.action ?? 'httpGet';
  return {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name: 'api',
    ...(options.namespace ? { namespace: options.namespace } : {}),
    containers: [
      {
        name: options.containerName ?? 'server',
        ports: [{ name: options.portName ?? 'web', containerPort: 8080 }],
        lifecycle: {
          postStart:
            action === 'exec'
              ? { exec: { command: ['true'] } }
              : { [action]: { port: options.hookPort ?? 'web' } },
        },
      },
    ],
  };
};

const input = (before: HelmLifecycleDocument, after: HelmLifecycleDocument) => ({
  before: {
    completeness: 'complete' as const,
    templates: [{ path: 'templates/api.yaml', documents: [before] }],
  },
  after: {
    completeness: 'complete' as const,
    templates: [{ path: 'templates/api.yaml', documents: [after] }],
  },
});

describe('Helm lifecycle container port references', () => {
  it('reports a renamed declared port as newly unresolved with its template and document', () => {
    const result = findHelmContainerPortReferenceRegressions(
      input(document({}), document({ portName: 'web-v2' })),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        workload: 'Deployment/api',
        container: 'server',
        hook: 'postStart.httpGet',
        portName: 'web',
        templatePath: 'templates/api.yaml',
        documentIndex: 0,
      }),
    ]);
  });

  it('reports a hook changed from a resolved name to a different unresolved name', () => {
    const result = findHelmContainerPortReferenceRegressions(
      input(
        document({ portName: 'http', hookPort: 'http' }),
        document({ portName: 'http', hookPort: 'metrics' }),
      ),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({ hook: 'postStart.httpGet', portName: 'metrics' }),
    ]);
  });

  it('does not report a hook changed from one unresolved name to another', () => {
    const before = {
      ...document({}),
      containers: [
        {
          name: 'server',
          ports: [
            { name: 'http', containerPort: 8080 },
            { name: 'old', containerPort: 8081 },
          ],
          lifecycle: { postStart: { httpGet: { port: 'broken' } } },
        },
      ],
    };
    const after = {
      ...document({}),
      containers: [
        {
          name: 'server',
          ports: [{ name: 'http', containerPort: 8080 }],
          lifecycle: { postStart: { httpGet: { port: 'old' } } },
        },
      ],
    };
    expect(findHelmContainerPortReferenceRegressions(input(before, after)).findings).toEqual([]);
  });

  it('does not resolve a reference from another container or namespace', () => {
    const base = document({});
    const after = {
      ...document({ portName: 'web-v2' }),
      containers: [
        {
          name: 'server',
          ports: [{ name: 'web-v2', containerPort: 8080 }],
          lifecycle: { postStart: { httpGet: { port: 'web' } } },
        },
        { name: 'sidecar', ports: [{ name: 'web', containerPort: 8081 }] },
      ],
    };
    expect(findHelmContainerPortReferenceRegressions(input(base, after)).findings).toHaveLength(1);

    const mixedNamespace = {
      before: {
        completeness: 'complete' as const,
        templates: [{ path: 'templates/api.yaml', documents: [document({ namespace: 'blue' })] }],
      },
      after: {
        completeness: 'complete' as const,
        templates: [
          {
            path: 'templates/api.yaml',
            documents: [document({ namespace: 'green', portName: 'web-v2' })],
          },
        ],
      },
    };
    expect(findHelmContainerPortReferenceRegressions(mixedNamespace).findings).toHaveLength(0);
  });

  it('tolerates duplicate port declarations and clean reordering', () => {
    const before = document({});
    const after = {
      ...document({}),
      containers: [
        {
          name: 'server',
          ports: [
            { name: 'other', containerPort: 9090 },
            { name: 'web', containerPort: 8080 },
            { name: 'web', containerPort: 8181 },
          ],
          lifecycle: { postStart: { httpGet: { port: 'web' } } },
        },
      ],
    };
    expect(findHelmContainerPortReferenceRegressions(input(before, after)).findings).toEqual([]);
  });

  it('keeps numeric ports and unsupported actions separate from unresolved names', () => {
    const numeric = {
      ...document({ hookPort: 8080 }),
      containers: [
        { name: 'server', ports: [], lifecycle: { preStop: { tcpSocket: { port: 8080 } } } },
      ],
    };
    const unsupported = {
      ...document({ action: 'exec' }),
      containers: [
        { name: 'server', ports: [], lifecycle: { preStop: { exec: { command: ['true'] } } } },
      ],
    };
    const result = findHelmContainerPortReferenceRegressions(input(document({}), numeric));
    expect(result.findings).toEqual([]);
    expect(result.numericReferences).toHaveLength(1);
    const unsupportedResult = findHelmContainerPortReferenceRegressions(
      input(document({}), unsupported),
    );
    expect(unsupportedResult.unsupportedActions).toHaveLength(1);
  });

  it('marks incomplete renders inconclusive and emits no regression findings', () => {
    const data = input(document({}), document({ portName: 'web-v2' }));
    const result = findHelmContainerPortReferenceRegressions({
      ...data,
      after: { ...data.after, completeness: 'incomplete' },
    });
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
  });
});
