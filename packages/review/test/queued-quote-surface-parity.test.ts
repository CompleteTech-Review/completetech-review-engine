import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../fixtures/review/queued-quote-surface-parity-v1.json', import.meta.url),
    ),
    'utf8',
  ),
) as {
  maxChangedLinesAuto: number;
  cases: {
    name: string;
    quote: {
      formulaVersion: 1;
      additions: number;
      deletions: number;
      presetDepthFactor: number;
      reviewUnits: number;
    };
    title: string;
    summary: string;
    text: string;
  }[];
};

const headSha = 'a'.repeat(40);

function recordingWriter() {
  const creates: CheckRunCreateRequest[] = [];
  const writer: CheckRunWriter = {
    async create(request) {
      creates.push(request);
      return {
        id: 1,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      } satisfies CheckRunRecord;
    },
    async get() {
      throw new Error('unexpected get');
    },
    async update() {
      throw new Error('unexpected update');
    },
  };
  return { writer, creates };
}

describe('queued review quote surface parity', () => {
  it.each(fixture.cases)('writes independently specified quote for $name', async (example) => {
    const { writer, creates } = recordingWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId: 'parity-run',
      headSha,
      dashboardOrigin: 'https://app.example.test',
      queuedEstimate: {
        runId: 'parity-run',
        headSha,
        quote: example.quote,
        maxChangedLinesAuto: fixture.maxChangedLinesAuto,
      },
    });

    await lifecycle.queue();

    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      status: 'queued',
      output: { title: example.title, summary: example.summary, text: example.text },
    });
  });

  it('refuses inconsistent units before the writer can create a check', async () => {
    const { writer, creates } = recordingWriter();
    expect(() =>
      createAggregateCheckLifecycle(writer, {
        runId: 'parity-run',
        headSha,
        dashboardOrigin: 'https://app.example.test',
        queuedEstimate: {
          runId: 'parity-run',
          headSha,
          quote: { ...fixture.cases[2]!.quote, reviewUnits: 21 },
          maxChangedLinesAuto: fixture.maxChangedLinesAuto,
        },
      }),
    ).toThrow('Inconsistent review quote');
    expect(creates).toEqual([]);
  });
});
