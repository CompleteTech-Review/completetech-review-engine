import { describe, expect, it } from 'vitest';
import { findHelmContainerEnvOrderRegressions } from '../src/helm-container-env-order.js';
import type {
  HelmEnvOrderContainer,
  HelmEnvOrderDocument,
  HelmEnvOrderRender,
} from '../src/helm-container-env-order.js';

const doc = (options: {
  apiVersion?: string;
  kind?: string;
  name?: string;
  namespace?: string;
  documentIndex?: number;
  containers?: readonly HelmEnvOrderContainer[];
  initContainers?: readonly HelmEnvOrderContainer[];
}): HelmEnvOrderDocument => ({
  documentIndex: options.documentIndex ?? 0,
  apiVersion: options.apiVersion ?? 'apps/v1',
  kind: options.kind ?? 'Deployment',
  name: options.name ?? 'api',
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  containers: options.containers ?? [],
  ...(options.initContainers === undefined ? {} : { initContainers: options.initContainers }),
});

const render = (
  documents: readonly HelmEnvOrderDocument[],
  options: { path?: string; completeness?: 'complete' | 'incomplete' | 'failed' } = {},
): HelmEnvOrderRender => ({
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/api.yaml', documents }],
});

describe('Helm container environment variable ordering checks', () => {
  it('reports an order-only change where a literal expansion moves before its source', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'super-secret-host.internal' },
              { name: 'URL', value: 'https://$(HOST)/v1' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'URL', value: 'https://$(HOST)/v1' },
              { name: 'HOST', value: 'super-secret-host.internal' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.limitations).toEqual([]);
    expect(result.findings).toEqual([
      {
        workload: 'Deployment/api',
        container: 'server',
        containerScope: 'container',
        consumerName: 'URL',
        sourceName: 'HOST',
        sourceKind: 'value',
        consumerIndex: 0,
        sourceIndex: 1,
        previousConsumerIndex: 1,
        previousSourceIndex: 0,
        useCount: 1,
        templatePath: 'templates/api.yaml',
        documentIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('super-secret-host.internal');
    expect(serialized).not.toContain('https://');
  });

  it('checks init containers and isolates them from ordinary containers with the same name', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'setup',
            env: [
              { name: 'BASE', value: 'ok' },
              { name: 'TARGET', value: '$(BASE)/app' },
            ],
          },
        ],
        initContainers: [
          {
            name: 'setup',
            env: [
              { name: 'BASE', value: 'init-ok' },
              { name: 'TARGET', value: '$(BASE)/init' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'setup',
            env: [
              { name: 'BASE', value: 'ok' },
              { name: 'TARGET', value: '$(BASE)/app' },
            ],
          },
        ],
        initContainers: [
          {
            name: 'setup',
            env: [
              { name: 'TARGET', value: '$(BASE)/init' },
              { name: 'BASE', value: 'init-ok' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([
      expect.objectContaining({
        container: 'setup',
        containerScope: 'initContainer',
        consumerName: 'TARGET',
        sourceName: 'BASE',
        consumerIndex: 0,
        sourceIndex: 1,
      }),
    ]);
  });

  it('reports a regression when a source supplied by valueFrom moves after its consumer', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'worker',
            env: [
              {
                name: 'DB_PASS',
                valueFrom: { secretKeyRef: { name: 'db-secret', key: 'password' } },
              },
              { name: 'DB_URL', value: 'postgres://app:$(DB_PASS)@db/main' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'worker',
            env: [
              { name: 'DB_URL', value: 'postgres://app:$(DB_PASS)@db/main' },
              {
                name: 'DB_PASS',
                valueFrom: { secretKeyRef: { name: 'db-secret', key: 'password' } },
              },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([
      expect.objectContaining({
        consumerName: 'DB_URL',
        sourceName: 'DB_PASS',
        sourceKind: 'valueFrom',
        consumerIndex: 0,
        sourceIndex: 1,
        previousConsumerIndex: 1,
        previousSourceIndex: 0,
      }),
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('db-secret');
    expect(serialized).not.toContain('password');
  });

  it('distinguishes escaped dollar signs from live expansions', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'TOKEN', value: 'tok' },
              { name: 'ESCAPED_EVEN', value: '$$(TOKEN)' },
              { name: 'ESCAPED_FOUR', value: '$$$$(TOKEN)' },
              { name: 'ESCAPED_ODD', value: '$$$(TOKEN)' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'ESCAPED_EVEN', value: '$$(TOKEN)' },
              { name: 'ESCAPED_FOUR', value: '$$$$(TOKEN)' },
              { name: 'ESCAPED_ODD', value: '$$$(TOKEN)' },
              { name: 'TOKEN', value: 'tok' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([
      expect.objectContaining({
        consumerName: 'ESCAPED_ODD',
        sourceName: 'TOKEN',
        useCount: 1,
      }),
    ]);
  });

  it('counts multiple uses in one variable and reports multiple consumers independently', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'api.local' },
              { name: 'ENDPOINTS', value: '$(HOST):80,$(HOST):443' },
              { name: 'ORIGIN', value: 'https://$(HOST)' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'ENDPOINTS', value: '$(HOST):80,$(HOST):443' },
              { name: 'ORIGIN', value: 'https://$(HOST)' },
              { name: 'HOST', value: 'api.local' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([
      expect.objectContaining({
        consumerName: 'ENDPOINTS',
        sourceName: 'HOST',
        useCount: 2,
      }),
      expect.objectContaining({
        consumerName: 'ORIGIN',
        sourceName: 'HOST',
        useCount: 1,
      }),
    ]);
  });

  it('does not report previously unresolved or pre-existing out-of-order expressions as regressions', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'PRE_ORDER', value: '$(LATE)' },
              { name: 'LATE', value: 'v1' },
              { name: 'MISSING', value: '$(EXTERNAL)' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'PRE_ORDER', value: '$(LATE)' },
              { name: 'MISSING', value: '$(EXTERNAL)' },
              { name: 'LATE', value: 'v1' },
              { name: 'EXTERNAL', value: 'now-declared' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.preExistingOutOfOrder).toEqual([
      expect.objectContaining({
        consumerName: 'MISSING',
        sourceName: 'EXTERNAL',
      }),
      expect.objectContaining({
        consumerName: 'PRE_ORDER',
        sourceName: 'LATE',
      }),
    ]);
    expect(result.unresolvedReferences).toEqual([]);
  });

  it('keeps isolated workloads and namespaces with identical variable names separate', () => {
    const before = render([
      doc({
        name: 'api',
        namespace: 'blue',
        documentIndex: 0,
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'blue.local' },
              { name: 'URL', value: 'https://$(HOST)' },
            ],
          },
        ],
      }),
      doc({
        name: 'api',
        namespace: 'green',
        documentIndex: 1,
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'green.local' },
              { name: 'URL', value: 'https://$(HOST)' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        name: 'api',
        namespace: 'blue',
        documentIndex: 0,
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'blue.local' },
              { name: 'URL', value: 'https://$(HOST)' },
            ],
          },
        ],
      }),
      doc({
        name: 'api',
        namespace: 'green',
        documentIndex: 1,
        containers: [
          {
            name: 'server',
            env: [
              { name: 'URL', value: 'https://$(HOST)' },
              { name: 'HOST', value: 'green.local' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.findings).toEqual([
      expect.objectContaining({
        workload: 'Deployment/api',
        namespace: 'green',
        container: 'server',
        consumerName: 'URL',
        sourceName: 'HOST',
      }),
    ]);

    const omittedVsExplicit = findHelmContainerEnvOrderRegressions({
      before: render([
        doc({
          name: 'api',
          containers: [
            {
              name: 'server',
              env: [
                { name: 'HOST', value: 'default' },
                { name: 'URL', value: '$(HOST)' },
              ],
            },
          ],
        }),
      ]),
      after: render([
        doc({
          name: 'api',
          namespace: 'default',
          containers: [
            {
              name: 'server',
              env: [
                { name: 'URL', value: '$(HOST)' },
                { name: 'HOST', value: 'default' },
              ],
            },
          ],
        }),
      ]),
    });
    expect(omittedVsExplicit.findings).toEqual([]);
  });

  it('reports limitations for duplicate declarations, envFrom, implicit sources, and incomplete observations', () => {
    const base = render([
      doc({
        containers: [
          {
            name: 'dup',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
            ],
          },
          {
            name: 'from',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
            ],
          },
          {
            name: 'implicit',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
            ],
          },
          {
            name: 'partial',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
            ],
          },
        ],
      }),
    ]);
    const after = render([
      doc({
        containers: [
          {
            name: 'dup',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
              { name: 'HOST', value: 'b' },
            ],
          },
          {
            name: 'from',
            envFrom: [{ configMapRef: { name: 'shared' } }],
            env: [
              { name: 'URL', value: '$(HOST)' },
              { name: 'HOST', value: 'a' },
            ],
          },
          {
            name: 'implicit',
            hasImplicitEnv: true,
            env: [
              { name: 'URL', value: '$(HOST)' },
              { name: 'HOST', value: 'a' },
            ],
          },
          {
            name: 'partial',
            envComplete: false,
            env: [
              { name: 'URL', value: '$(HOST)' },
              { name: 'HOST', value: 'a' },
            ],
          },
        ],
      }),
    ]);

    const result = findHelmContainerEnvOrderRegressions({ before: base, after });
    expect(result.findings).toEqual([]);
    expect(result.limitations.map((item) => [item.container, item.code])).toEqual([
      ['dup', 'duplicate-env-declaration'],
      ['from', 'env-from-present'],
      ['implicit', 'implicit-env-source'],
      ['partial', 'incomplete-container-env'],
    ]);
  });

  it('marks incomplete or failed renders inconclusive and emits no regression findings', () => {
    const before = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [
              { name: 'HOST', value: 'a' },
              { name: 'URL', value: '$(HOST)' },
            ],
          },
        ],
      }),
    ]);
    const after = render(
      [
        doc({
          containers: [
            {
              name: 'server',
              env: [
                { name: 'URL', value: '$(HOST)' },
                { name: 'HOST', value: 'a' },
              ],
            },
          ],
        }),
      ],
      { completeness: 'incomplete' },
    );

    const result = findHelmContainerEnvOrderRegressions({ before, after });
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.limitations).toEqual([
      expect.objectContaining({
        code: 'incomplete-render',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('rejects invalid input and entries specifying both value and valueFrom', () => {
    const valid = render([doc({ containers: [{ name: 'server', env: [] }] })]);
    const both = render([
      doc({
        containers: [
          {
            name: 'server',
            env: [{ name: 'BAD', value: 'x', valueFrom: { configMapKeyRef: {} } }],
          },
        ],
      }),
    ]);
    expect(() => findHelmContainerEnvOrderRegressions({ before: valid, after: both })).toThrow(
      'invalid normalized input',
    );
  });
});
