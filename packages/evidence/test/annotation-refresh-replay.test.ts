import { describe, expect, it } from 'vitest';
import { ingestCheckAnnotations, type AnnotationScope } from '../src/check-annotation-ingestion.js';
import { normalizeSarif } from '../src/sarif.js';

const scope = (headSha = 'a'.repeat(40)): AnnotationScope => ({
  installationId: 1,
  repositoryId: 2,
  headSha,
});

const annotation = (message: string) => ({
  path: 'src/a.ts',
  start_line: 5,
  end_line: 5,
  message,
  annotation_level: 'warning',
});

function sarif(message: string, appId: number, checkRunId: number) {
  return normalizeSarif(
    Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: `checker-${appId}`, version: '1' } },
            results: [
              {
                ruleId: `rule-${checkRunId}`,
                level: 'warning',
                message: { text: message },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'src/a.ts' },
                      region: { startLine: 5 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    ),
    {
      toolName: `checker-${appId}`,
      toolVersion: '1',
      tier: 1,
    },
  );
}

type Read = {
  readonly appId: number;
  readonly checkRunId: number;
  readonly annotations: readonly unknown[];
};

function reader(reads: Read[], failRun?: number) {
  const calls: Array<{ id: number; headSha: string }> = [];
  return {
    calls,
    readAnnotations: async (id: number, headSha: string) => {
      calls.push({ id, headSha });
      if (id === failRun) throw new Error('reader failed');
      const found = reads.find((item) => item.checkRunId === id);
      if (!found) throw new Error(`missing fixture for run ${id}`);
      return { ...scope(headSha), ...found };
    },
  };
}

const provenance = (appId: number, checkRunId: number) => ({
  appId,
  checkRunId,
  toolName: `checker-${appId}`,
  toolVersion: '1',
  tier: 1 as const,
});

function refresh(input: {
  headSha?: string;
  runIds: number[];
  reads: Read[];
  uploads?: ReturnType<typeof sarif>[];
  unrelated?: Array<{ appId: number; checkRunId: number }>;
  failRun?: number;
}) {
  const targetScope = scope(input.headSha);
  const fake = reader(input.reads, input.failRun);
  const task = ingestCheckAnnotations({
    scope: targetScope,
    complete: true,
    checkRunIds: input.runIds,
    uploads: (input.uploads ?? []).map((evidence) => ({
      ...targetScope,
      evidence,
      ...(input.unrelated ? { unrelatedCheckRuns: input.unrelated } : {}),
    })),
    reader: fake,
    toolProvenance: provenance,
  });
  return { task, calls: fake.calls };
}

describe('annotation refresh replay', () => {
  it('reconciles each complete upload snapshot without changing earlier results', async () => {
    const first = await refresh({
      runIds: [4],
      reads: [{ appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] }],
    }).task;
    expect(first[0]).toMatchObject({ countable: [0], unresolved: [] });

    const overlapping = await refresh({
      runIds: [4],
      reads: [{ appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] }],
      uploads: [sarif('diagnostic', 9, 90)],
    }).task;
    expect(overlapping[0]).toMatchObject({ countable: [], unresolved: [0] });

    const independentlyVerified = await refresh({
      runIds: [4, 5],
      reads: [
        { appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] },
        { appId: 3, checkRunId: 5, annotations: [annotation('unrelated diagnostic')] },
      ],
      uploads: [sarif('diagnostic', 9, 90)],
      unrelated: [{ appId: 3, checkRunId: 5 }],
    }).task;
    expect(
      independentlyVerified.map(({ checkRun, countable, unresolved }) => ({
        checkRun,
        countable,
        unresolved,
      })),
    ).toEqual([
      { checkRun: { appId: 3, checkRunId: 4 }, countable: [], unresolved: [0] },
      { checkRun: { appId: 3, checkRunId: 5 }, countable: [0], unresolved: [] },
    ]);

    // Run number 4 from app 7 is a separate source identity. App 3's attestation
    // cannot establish that the same-numbered run from app 7 is unrelated.
    const otherApp = await refresh({
      runIds: [4],
      reads: [{ appId: 7, checkRunId: 4, annotations: [annotation('other app diagnostic')] }],
      uploads: [sarif('uploaded diagnostic', 9, 90)],
      unrelated: [{ appId: 3, checkRunId: 4 }],
    }).task;
    expect(otherApp[0]).toMatchObject({
      checkRun: { appId: 7, checkRunId: 4 },
      countable: [],
      unresolved: [0],
    });

    expect(first[0]).toMatchObject({ countable: [0], unresolved: [] });
    expect(overlapping[0]).toMatchObject({ countable: [], unresolved: [0] });
    expect(independentlyVerified[1]).toMatchObject({ countable: [0], unresolved: [] });
  });

  it('rejects incomplete refreshes and never returns a partial answer after a read fails', async () => {
    await expect(
      ingestCheckAnnotations({
        scope: scope(),
        complete: false,
        checkRunIds: [4],
        uploads: [],
        reader: reader([{ appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] }]),
        toolProvenance: provenance,
      }),
    ).rejects.toThrow();

    const previous = await refresh({
      runIds: [4],
      reads: [{ appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] }],
    }).task;
    const laterHead = refresh({
      runIds: [4],
      reads: [{ appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] }],
      headSha: 'b'.repeat(40),
    });
    const later = await laterHead.task;
    expect(later).toMatchObject([{ countable: [0], unresolved: [] }]);
    expect(laterHead.calls).toEqual([{ id: 4, headSha: 'b'.repeat(40) }]);

    const failed = refresh({
      runIds: [4, 5],
      reads: [
        { appId: 3, checkRunId: 4, annotations: [annotation('diagnostic')] },
        { appId: 3, checkRunId: 5, annotations: [annotation('second')] },
      ],
      headSha: 'b'.repeat(40),
      failRun: 5,
    });
    await expect(failed.task).rejects.toThrow('reader failed');
    expect(failed.calls).toEqual([
      { id: 4, headSha: 'b'.repeat(40) },
      { id: 5, headSha: 'b'.repeat(40) },
    ]);
    expect(previous[0]).toMatchObject({ countable: [0], unresolved: [] });
  });
});
