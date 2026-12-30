import { describe, expect, it, vi } from 'vitest';
import {
  runPipelinePackReportsWithConfig,
  type PipelinePackConfigRequest,
} from '../src/pipeline-pack-config.js';
import { normalizeSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
};
const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
function setup() {
  const request: PipelinePackConfigRequest = {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        ids.map((id) => [id, { version: '1.2.3', normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: {
      ...binding,
      snapshotId: '44444444-4444-4444-4444-444444444444',
      contentHash: 'b'.repeat(64),
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: ids.map((toolId, i) => ({
      toolId,
      version: '1.2.3',
      repositoryIdentity: { baseRepositoryId: '42', headRepositoryId: '43' },
      repositoryConfigRef: `unselected-repository-${toolId}`,
      platformConfigRef: `platform-${toolId}`,
      binding: {
        ...binding,
        artifactId:
          `${i + 3}`.repeat(8) +
          `-${`${i + 3}`.repeat(4)}-${`${i + 3}`.repeat(4)}-${`${i + 3}`.repeat(4)}-${`${i + 3}`.repeat(12)}`,
      },
    })),
  };
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => ({
    status: 'succeeded',
    report: Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [{ tool: { driver: { name: input.toolId, version: input.version } }, results: [] }],
      }),
    ),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { request, execute, ingest };
}

describe('PipelineGuard report config composition', () => {
  it('selects each fork tool independently and exposes provenance', async () => {
    const s = setup();
    const result = await runPipelinePackReportsWithConfig(s.request, s);
    expect(result.map(({ configuration }) => configuration)).toEqual(
      ids.map((toolId) => ({
        status: 'selected',
        source: 'platform',
        configurationRef: `platform-${toolId}`,
      })),
    );
    expect(s.execute.mock.calls.map(([input]) => [input.toolId, input.configurationRef])).toEqual(
      ids.map((toolId) => [toolId, `platform-${toolId}`]),
    );
    expect(s.ingest.mock.calls.map(([input]) => input.toolPack?.configurationRef)).toEqual(
      ids.map((toolId) => `platform-${toolId}`),
    );
    expect(s.execute.mock.calls.flatMap(([input]) => Object.values(input))).not.toContain(
      'unselected-repository-actionlint',
    );
  });

  it('resolves every tool before execution and preserves unavailable selector reasons', async () => {
    const s = setup();
    s.request = {
      ...s.request,
      tools: s.request.tools.map((tool, index) => {
        if (index === 1) {
          const { platformConfigRef: _platformConfigRef, ...withoutPlatform } = tool;
          return withoutPlatform;
        }
        if (index === 2) return { ...tool, repositoryIdentity: { baseRepositoryId: '42' } };
        return tool;
      }),
    };
    const result = await runPipelinePackReportsWithConfig(s.request, s);
    expect(result.map((item) => item.configuration)).toEqual([
      { status: 'selected', source: 'platform', configurationRef: 'platform-actionlint' },
      { status: 'unavailable', reason: 'platform_config_unavailable' },
      { status: 'unavailable', reason: 'repository_identity_unknown' },
    ]);
    expect(s.execute.mock.calls.map(([input]) => input.toolId)).toEqual(['actionlint']);
    expect(s.ingest).toHaveBeenCalledTimes(1);
  });

  it('selects trusted repository configuration for a same-repository review', async () => {
    const s = setup();
    s.request = {
      ...s.request,
      tools: s.request.tools.map((tool, index) =>
        index === 0
          ? { ...tool, repositoryIdentity: { baseRepositoryId: '42', headRepositoryId: '42' } }
          : tool,
      ),
    };
    const result = await runPipelinePackReportsWithConfig(s.request, s);
    expect(result[0]).toMatchObject({
      configuration: {
        status: 'selected',
        source: 'repository',
        configurationRef: 'unselected-repository-actionlint',
      },
    });
    expect(s.execute.mock.calls[0]?.[0].configurationRef).toBe('unselected-repository-actionlint');
    expect(s.ingest.mock.calls[0]?.[0].toolPack?.configurationRef).toBe(
      'unselected-repository-actionlint',
    );
  });

  it('rejects invalid tool selections before resolving or calling ports', async () => {
    const s = setup();
    s.request = { ...s.request, tools: [s.request.tools[0]!, { ...s.request.tools[0]! }] };
    await expect(runPipelinePackReportsWithConfig(s.request, s)).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('rejects sparse tool selections before resolving or calling ports', async () => {
    const s = setup();
    const tools = [...s.request.tools];
    delete tools[1];
    s.request = { ...s.request, tools };
    await expect(runPipelinePackReportsWithConfig(s.request, s)).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
});
