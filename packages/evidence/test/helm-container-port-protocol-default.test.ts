import { describe, expect, it } from 'vitest';
import { compareHelmContainerPortProtocols } from '../src/helm-container-port-protocol-default.js';
import type { HelmPortProtocolDocument } from '../src/helm-container-port-protocol-default.js';

const doc = (
  options: {
    namespace?: string;
    kind?: string;
    name?: string;
    containers?: HelmPortProtocolDocument['workload']['containers'];
    documentIndex?: number;
  } = {},
): HelmPortProtocolDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    containers: options.containers ?? [
      { name: 'server', ports: [{ name: 'web', containerPort: 8080 }] },
    ],
  },
});
const render = (documents: readonly HelmPortProtocolDocument[], path = 'templates/api.yaml') => ({
  completeness: 'complete' as const,
  templates: [{ path, documents }],
});
const compare = (
  before: readonly HelmPortProtocolDocument[],
  after: readonly HelmPortProtocolDocument[],
) => compareHelmContainerPortProtocols({ before: render(before), after: render(after) });

describe('Helm named container port protocol default comparison', () => {
  it('reports UDP to omitted protocol even when the number is unchanged', () => {
    const result = compare(
      [
        doc({
          containers: [
            { name: 'server', ports: [{ name: 'web', containerPort: 8080, protocol: 'UDP' }] },
          ],
        }),
      ],
      [doc()],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        portName: 'web',
        container: 'server',
        fromProtocol: 'UDP',
        toProtocol: 'TCP',
        fromPort: 8080,
        toPort: 8080,
      }),
    ]);
  });

  it('treats omitted and explicit TCP as equivalent', () => {
    expect(
      compare(
        [doc()],
        [
          doc({
            containers: [
              { name: 'server', ports: [{ name: 'web', containerPort: 8080, protocol: 'TCP' }] },
            ],
          }),
        ],
      ).findings,
    ).toEqual([]);
  });

  it('reports numeric changes without protocol drift', () => {
    const result = compare(
      [doc()],
      [doc({ containers: [{ name: 'server', ports: [{ name: 'web', containerPort: 9090 }] }] })],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        fromProtocol: 'TCP',
        toProtocol: 'TCP',
        fromPort: 8080,
        toPort: 9090,
      }),
    ]);
  });

  it('pairs workloads across reordered templates and returns deterministic findings', () => {
    const before = render([
      doc({
        name: 'zeta',
        documentIndex: 0,
        containers: [
          { name: 'server', ports: [{ name: 'web', containerPort: 80, protocol: 'UDP' }] },
        ],
      }),
      doc({
        name: 'alpha',
        documentIndex: 1,
        containers: [
          { name: 'server', ports: [{ name: 'web', containerPort: 80, protocol: 'UDP' }] },
        ],
      }),
    ]);
    const after = render(
      [doc({ name: 'alpha', documentIndex: 0 }), doc({ name: 'zeta', documentIndex: 1 })],
      'other/template.yaml',
    );
    const result = compareHelmContainerPortProtocols({ before, after });
    expect(result.findings.map((finding) => finding.workload.name)).toEqual(['alpha', 'zeta']);
    expect(result.findings.every((finding) => finding.evidenceLevel === 'static_tool')).toBe(true);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('keeps same port names in different containers separate', () => {
    const result = compare(
      [
        doc({
          containers: [
            { name: 'server', ports: [{ name: 'web', containerPort: 8080, protocol: 'UDP' }] },
            { name: 'sidecar', ports: [{ name: 'web', containerPort: 9090 }] },
          ],
        }),
      ],
      [
        doc({
          containers: [
            { name: 'server', ports: [{ name: 'web', containerPort: 8080 }] },
            { name: 'sidecar', ports: [{ name: 'web', containerPort: 9090, protocol: 'UDP' }] },
          ],
        }),
      ],
    );
    expect(
      result.findings.map((finding) => [
        finding.container,
        finding.fromProtocol,
        finding.toProtocol,
      ]),
    ).toEqual([
      ['server', 'UDP', 'TCP'],
      ['sidecar', 'TCP', 'UDP'],
    ]);
  });

  it('reports duplicate named ports as ambiguous and suppresses that comparison', () => {
    const result = compare(
      [
        doc({
          containers: [
            {
              name: 'server',
              ports: [
                { name: 'web', containerPort: 80, protocol: 'UDP' },
                { name: 'web', containerPort: 81 },
              ],
            },
          ],
        }),
      ],
      [doc()],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'ambiguous-port-name', portName: 'web', side: 'before' }),
    ]);
  });

  it('returns no comparison for incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        compareHelmContainerPortProtocols({
          before: render([doc()]),
          after: { completeness, templates: [] },
        }),
      ).toMatchObject({
        status: 'inconclusive',
        findings: [],
        diagnostics: [{ code: 'render-unavailable', side: 'after', completeness }],
      });
    }
  });

  it('rejects malformed and incomplete normalized structures', () => {
    const invalid = [
      { ...render([doc()]), templates: [{ path: '../unsafe', documents: [doc()] }] },
      render([
        doc({ containers: [{ name: 'server', ports: [{ name: 'web', containerPort: 0 }] }] }),
      ]),
      render([
        doc({
          containers: [
            {
              name: 'server',
              ports: [{ name: 'web', containerPort: 80, protocol: 'SCTP' as 'TCP' }],
            },
          ],
        }),
      ]),
      render([doc(), doc({ documentIndex: 0 })]),
    ];
    for (const before of invalid) {
      expect(() => compareHelmContainerPortProtocols({ before, after: render([doc()]) })).toThrow(
        'invalid normalized input',
      );
    }
  });
});
