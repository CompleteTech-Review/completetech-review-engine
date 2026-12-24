import { readFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { IngressDatabaseEvent } from '@ctr/db';
import type { OutboxDispatchEvent } from '@ctr/queue';
import { expect } from 'vitest';
import {
  endpoint,
  payload,
  send,
  type ResponseResult,
  type useIngressFixture,
} from './durable-ingress-fixture.js';
import {
  checkpointQuery,
  classifyReceipts,
  writeReferenceCheckpoint,
} from './reference-checkpoint.js';

function hostResourceContract() {
  const read = (path: string) => {
    try {
      return readFileSync(path, 'utf8').trim();
    } catch {
      return 'unavailable';
    }
  };
  return {
    availableParallelism: availableParallelism(),
    hostMemoryBytes: totalmem(),
    cpuAffinity:
      read('/proc/self/status').match(/^Cpus_allowed_list:\s*(.*)$/m)?.[1] ?? 'unavailable',
    cgroupCpuMax: read('/sys/fs/cgroup/cpu.max'),
    cgroupV1CpuQuota: read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'),
    cgroupMemoryMax: read('/sys/fs/cgroup/memory.max'),
    cpuRestriction: 'No CPU limit imposed by this harness; report host-visible settings only',
    memoryScope:
      'API/test process RSS only; PostgreSQL and LocalStack reside in separate processes',
  };
}

type StageAggregate = { count: number; totalMs: number; maxMs: number; histogram: number[] };
const STAGE_BUCKETS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 4000, 8000];
function aggregateStage(
  aggregates: Map<string, StageAggregate>,
  event: Readonly<OutboxDispatchEvent>,
) {
  const key = `${event.phase}:${event.outcome}:${event.reason ?? 'none'}`;
  const aggregate = aggregates.get(key) ?? {
    count: 0,
    totalMs: 0,
    maxMs: 0,
    histogram: Array.from({ length: STAGE_BUCKETS_MS.length + 1 }, () => 0),
  };
  aggregate.count++;
  aggregate.totalMs += event.durationMs;
  aggregate.maxMs = Math.max(aggregate.maxMs, event.durationMs);
  const bucket = STAGE_BUCKETS_MS.findIndex((edge) => event.durationMs <= edge);
  aggregate.histogram[bucket < 0 ? STAGE_BUCKETS_MS.length : bucket]!++;
  aggregates.set(key, aggregate);
}
function hostPressureSample() {
  const pressure: Record<string, number | null> = {};
  for (const kind of ['cpu', 'memory', 'io']) {
    let text = '';
    try {
      text = readFileSync(`/proc/pressure/${kind}`, 'utf8').slice(0, 4096);
    } catch {
      /* Unsupported hosts report missing values. */
    }
    for (const scope of ['some', 'full']) {
      const line = text.split('\n').find((candidate) => candidate.startsWith(`${scope} `));
      for (const field of ['avg10', 'total']) {
        const value = line?.match(new RegExp(`(?:^| )${field}=([0-9.]+)`))?.[1];
        pressure[`${kind}_${scope}_${field}`] = value === undefined ? null : Number(value);
      }
    }
  }
  return pressure;
}

export async function exerciseReference(
  { database, setup }: ReturnType<typeof useIngressFixture>,
  queueEndpoint = endpoint!,
  variant: 'direct' | 'finite-send-latency' = 'direct',
  proxyStats?: () => Record<string, number>,
) {
  const stageAggregates = new Map<string, StageAggregate>();
  const instrumentedPrefix = process.env.CTR_REFERENCE_DIAGNOSTIC_FILE;
  const failurePrefix = process.env.CTR_REFERENCE_FAILURE_FILE;
  const diagnosticPrefix = instrumentedPrefix ?? failurePrefix;
  const failureOnly = Boolean(failurePrefix && !instrumentedPrefix);
  if (diagnosticPrefix && !diagnosticPrefix.startsWith('/'))
    throw new Error('Diagnostic file must be absolute');
  const diagnosticPath = diagnosticPrefix ? `${diagnosticPrefix}.${variant}.json` : undefined;
  const completed: Array<{ index: number; status: number }> = [];
  let diagnosticRows: Array<Record<string, unknown>> | null = null;
  let invalidReferences: number | null = null;
  let duplicateReferences: number | null = null;
  let unexpectedReferences: number | null = null;
  let probeTermination: 'three_empty' | 'batch_bound' | 'unreported' | 'unavailable' | null = null;
  const checkpoint = (phase: string, receiptIds: Set<string> | null = null) => {
    if (!diagnosticPath) return;
    const byDelivery = new Map(
      (diagnosticRows ?? []).map((row) => [String(row['delivery_id']), row]),
    );
    const offers = completed.map(({ index, status }) => {
      const result = completedResults.get(index);
      const row = result ? byDelivery.get(result.id) : undefined;
      const reference = row ? String(row['id']) : null;
      const state = row?.['state'];
      return {
        index,
        status,
        row: diagnosticRows === null ? 'unknown' : row ? 'present' : 'missing',
        state: state === 'pending' || state === 'queued' ? state : null,
        receiptObserved: reference && receiptIds ? receiptIds.has(reference) : null,
      };
    });
    const indexes = (predicate: (offer: (typeof offers)[number]) => boolean) =>
      offers.filter(predicate).map((offer) => offer.index);
    writeReferenceCheckpoint(diagnosticPath, {
      version: 2,
      variant,
      phase,
      incomplete: true,
      truncated: probeTermination === 'unreported' ? null : probeTermination === 'batch_bound',
      probeTermination,
      completedCount: completed.length,
      unknownOfferCount: 1000 - completed.length,
      rowSnapshot: diagnosticRows === null ? 'unknown' : 'available',
      receiptProbe:
        phase === 'drain-unavailable' ? 'unavailable' : receiptIds === null ? 'unknown' : 'partial',
      offers,
      intersections: {
        missingRow: diagnosticRows === null ? null : indexes((o) => o.row === 'missing'),
        pendingMissing:
          receiptIds === null
            ? null
            : indexes((o) => o.state === 'pending' && o.receiptObserved === false),
        acceptedMissing:
          receiptIds === null
            ? null
            : indexes((o) => o.status === 202 && o.receiptObserved === false),
        unavailableMissing:
          receiptIds === null
            ? null
            : indexes((o) => o.status === 503 && o.receiptObserved === false),
      },
      invalidReferences,
      duplicateReferences,
      unexpectedReferences,
      databaseStages,
    });
  };
  const completedResults = new Map<number, ResponseResult>();
  let workloadFailed = false;

  const stageWindows: Array<Map<string, StageAggregate>> = [];
  let started = 0;
  let droppedStageWindows = 0;
  const databaseStages: Record<string, { count: number; totalMs: number; maxMs: number }> = {};
  if (instrumentedPrefix) checkpoint('initial');
  const databaseObserver = instrumentedPrefix
    ? (event: Readonly<IngressDatabaseEvent>) => {
        const key = `${event.stage}:${event.outcome}`;
        const aggregate = databaseStages[key] ?? { count: 0, totalMs: 0, maxMs: 0 };
        aggregate.count++;
        aggregate.totalMs += event.durationMs;
        aggregate.maxMs = Math.max(aggregate.maxMs, event.durationMs);
        databaseStages[key] = aggregate;
      }
    : undefined;
  const { port, queue } = await setup(
    queueEndpoint,
    (event) => {
      if (started === 0) return;
      aggregateStage(stageAggregates, event);
      const window = Math.floor((performance.now() - started) / 1000);
      if (window >= 128) {
        droppedStageWindows++;
        return;
      }
      const aggregates = stageWindows[window] ?? new Map<string, StageAggregate>();
      stageWindows[window] = aggregates;
      aggregateStage(aggregates, event);
    },
    databaseObserver,
  );
  const rssBefore = process.memoryUsage().rss;
  const cpu = process.cpuUsage();
  let peakRss = rssBefore;
  const sample = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 10);
  started = performance.now();
  const hostSamples: Array<{
    atMs: number;
    timerLagMs: number;
    rssBytes: number;
    cpuUserMicros: number;
    cpuSystemMicros: number;
    pressure: Record<string, number | null>;
  }> = [];
  let sampleTicks = 0;
  let droppedHostSamples = 0;
  const captureHost = () => {
    const usage = process.cpuUsage(cpu);
    const atMs = performance.now() - started;
    const captured = {
      atMs,
      timerLagMs: atMs - sampleTicks * 1000,
      rssBytes: process.memoryUsage().rss,
      cpuUserMicros: usage.user,
      cpuSystemMicros: usage.system,
      pressure: hostPressureSample(),
    };
    sampleTicks++;
    if (hostSamples.length < 128) hostSamples.push(captured);
    else droppedHostSamples++;
  };
  captureHost();
  const hostSampler = setInterval(captureHost, 1000);
  const offers = Array.from({ length: 1000 }, (_, index) => ({
    index,
    at: index < 40 ? index * 25 : 1000 + (index - 40) * 100,
    bytes: index >= 990 ? 1_048_576 : index >= 900 ? 65_536 : 1024,
    binding: database.bindings[(index % 10 < 8 ? 0 : 2) + (index % 2)]!,
  }));
  let results: Array<
    ResponseResult & { targetAtMs: number; actualOfferAtMs: number; offerLagMs: number }
  >;
  try {
    results = await Promise.all(
      offers.map(async (offer) => {
        await delay(Math.max(0, offer.at - (performance.now() - started)));
        const body = payload(offer.binding, offer.bytes);
        const actualOfferAtMs = performance.now() - started;
        const response = await send(port, offer.binding, body);
        if (instrumentedPrefix) {
          completedResults.set(offer.index, response);
          completed.push({ index: offer.index, status: response.status });
          if (
            !workloadFailed &&
            (completed.length % 25 === 0 || completed.length === offers.length)
          )
            checkpoint('workload');
        }
        return {
          ...response,
          targetAtMs: offer.at,
          actualOfferAtMs,
          offerLagMs: actualOfferAtMs - offer.at,
        };
      }),
    );
  } catch (error) {
    workloadFailed = true;
    if (instrumentedPrefix) checkpoint('workload-failed');
    throw error;
  } finally {
    clearInterval(sample);
    clearInterval(hostSampler);
  }
  const offeredCompletionMs = performance.now() - started;
  const offerLags = results.map((result) => result.offerLagMs).sort((a, b) => a - b);
  const latencies = results.map((result) => result.latencyMs).sort((a, b) => a - b);
  const statuses = results.reduce<Record<string, number>>((counts, result) => {
    counts[String(result.status)] = (counts[String(result.status)] ?? 0) + 1;
    return counts;
  }, {});
  const diagnosticQuery: typeof database.query = async (sql, values) => {
    return checkpointQuery(
      () => database.query(sql, values),
      () => {
        if (instrumentedPrefix) checkpoint('query-failure');
      },
    );
  };
  const queueLatency = await diagnosticQuery(
    `SELECT count(*)::integer AS queued_count, percentile_cont(0.99) WITHIN GROUP (ORDER BY extract(epoch FROM (o.queued_at-o.created_at))*1000) AS p99_queue_commit_ms, max(extract(epoch FROM (o.queued_at-o.created_at))*1000)::float AS max_queue_commit_ms FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=ANY($1::text[]) AND o.state='queued'`,
    [results.map((result) => result.id)],
  );
  const expectedRows = (
    await diagnosticQuery(
      `SELECT d.delivery_id,o.id,o.state FROM __SCHEMA__.webhook_outbox o JOIN __SCHEMA__.webhook_deliveries d ON d.id=o.delivery_id WHERE d.delivery_id=ANY($1::text[])`,
      [results.map((result) => result.id)],
    )
  ).rows;
  const expectedReferences = expectedRows.map((row) => String(row['id']));
  if (instrumentedPrefix) {
    diagnosticRows = expectedRows;
    checkpoint('before-drain');
  }
  let bodies: string[] = [];
  let receiptProbeUnavailable = false;
  try {
    if (!instrumentedPrefix) bodies = await queue.drain();
    else {
      const helperUrl = new URL(
        '../../../../packages/queue/test/support/reference-diagnostic-drain.mjs',
        import.meta.url,
      );
      const helper = (await import(helperUrl.href)) as {
        diagnosticDrain(
          endpoint: string,
          queueUrl: string,
        ): Promise<{
          bodies: string[] | null;
          stats: {
            reason: 'three_empty' | 'batch_bound' | 'operation_error' | 'deadline_or_abort';
          };
        }>;
      };
      const observed = await helper.diagnosticDrain(endpoint!, queue.queueUrl);
      if (observed.bodies === null) {
        receiptProbeUnavailable = true;
        probeTermination = 'unavailable';
      } else {
        if (observed.stats.reason !== 'batch_bound' && observed.stats.reason !== 'three_empty')
          throw new Error('Invalid diagnostic probe termination');
        bodies = observed.bodies;
        probeTermination = observed.stats.reason;
      }
    }
  } catch {
    receiptProbeUnavailable = true;
    if (instrumentedPrefix) probeTermination = 'unavailable';
  }
  const references = new Set<string>();
  invalidReferences = 0;
  duplicateReferences = 0;
  for (const body of bodies) {
    try {
      const value = JSON.parse(body) as { version?: unknown; id?: unknown };
      if (
        Object.keys(value).length !== 2 ||
        value.version !== 1 ||
        typeof value.id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(value.id)
      )
        throw new Error();
      if (references.has(value.id)) duplicateReferences++;
      references.add(value.id);
    } catch {
      invalidReferences++;
    }
  }
  const classifyDiagnosticReceipts = () => {
    const deliveryToIndex = new Map(
      [...completedResults].map(([index, result]) => [result.id, index]),
    );
    const expected = new Map<string, number>();
    for (const row of diagnosticRows ?? []) {
      const index = deliveryToIndex.get(String(row['delivery_id']));
      if (index !== undefined) expected.set(String(row['id']), index);
    }
    const classified = classifyReceipts(bodies, expected);
    invalidReferences = classified.invalid;
    duplicateReferences = classified.duplicate;
    unexpectedReferences = classified.unexpected;
  };
  if (instrumentedPrefix && !receiptProbeUnavailable) classifyDiagnosticReceipts();
  if (receiptProbeUnavailable) {
    invalidReferences = null;
    duplicateReferences = null;
  }
  if (instrumentedPrefix)
    checkpoint(
      receiptProbeUnavailable ? 'drain-unavailable' : 'after-drain',
      receiptProbeUnavailable ? null : references,
    );
  const expectedReferenceSet = new Set(expectedReferences);
  const receiptEvidence = receiptProbeUnavailable
    ? {
        probe: 'unavailable',
        messageCount: null,
        uniqueReferences: null,
        invalidReferences: null,
        missingExpected: null,
        unexpectedReferences: null,
      }
    : {
        probe: 'ok',
        messageCount: bodies.length,
        uniqueReferences: references.size,
        invalidReferences,
        missingExpected: expectedReferences.filter((id) => !references.has(id)).length,
        unexpectedReferences: [...references].filter((id) => !expectedReferenceSet.has(id)).length,
      };
  const elapsed = performance.now() - started;
  const cpuUsed = process.cpuUsage(cpu);
  const pending = await database.query(
    `SELECT count(*)::integer AS pending,COALESCE(max(extract(epoch FROM clock_timestamp()-created_at)),0)::float AS oldest_seconds FROM __SCHEMA__.webhook_outbox WHERE state='pending'`,
  );
  const pendingClassification = await database.query(
    `SELECT attempts,last_outcome,count(*)::integer AS count FROM __SCHEMA__.webhook_outbox WHERE state='pending' GROUP BY attempts,last_outcome ORDER BY attempts,last_outcome`,
  );
  console.info(
    JSON.stringify({
      profile: 'engineering-reference-not-production-demand',
      variant,
      proxyStats: proxyStats?.(),
      resources: hostResourceContract(),
      durableQueueCommitLatency: queueLatency.rows[0],
      receiptEvidence,
      offered: offers.length,
      offeredCompletionMs,
      statuses,
      offerLagMs: {
        p50: offerLags[499],
        p95: offerLags[949],
        p99: offerLags[989],
        max: offerLags.at(-1),
      },
      hostSamples,
      droppedHostSamples,
      stageHistogramUpperBoundsMs: [...STAGE_BUCKETS_MS, 'infinity'],
      stageAggregates: Object.fromEntries(stageAggregates),
      stageWindows: stageWindows.map((aggregates, index) => ({
        second: index,
        stages: Object.fromEntries(aggregates),
      })),
      droppedStageWindows,
      failedOffers: results.flatMap((result, index) =>
        result.status === 202
          ? []
          : [
              {
                index,
                status: result.status,
                code: result.code,
                latencyMs: result.latencyMs,
                targetAtMs: result.targetAtMs,
                actualOfferAtMs: result.actualOfferAtMs,
                offerLagMs: result.offerLagMs,
              },
            ],
      ),
      pendingClassification: pendingClassification.rows,
      elapsedMs: elapsed,
      p50Ms: latencies[499],
      p95Ms: latencies[949],
      p99Ms: latencies[989],
      maxMs: latencies.at(-1),
      peakRssBytes: peakRss,
      rssBeforeBytes: rssBefore,
      cpuUserMicros: cpuUsed.user,
      cpuSystemMicros: cpuUsed.system,
      pending: pending.rows[0],
      topology:
        'one API process / owned PostgreSQL16 / supported LocalStack host / loopback / shared sender / 80:20 tenant skew',
      bodyCounts: { '1024': 900, '65536': 90, '1048576': 10 },
      sustainedOfferedPerSecond: 10,
      burstOfferedOverOneSecond: 40,
    }),
  );
  try {
    expect(stageAggregates.size).toBeGreaterThan(0);
    expect(receiptEvidence).toMatchObject({
      probe: 'ok',
      uniqueReferences: 1000,
      invalidReferences: 0,
      missingExpected: 0,
      unexpectedReferences: 0,
    });
    expect(queueLatency.rows[0]?.['queued_count']).toBe(1000);
    expect(stageAggregates.get('send:ok:none')?.count).toBe(1000);
    expect(stageAggregates.get('confirm:ok:none')?.count).toBe(1000);
    expect(results).toHaveLength(1000);
    expect(statuses).toEqual({ '202': 1000 });
    expect(latencies.at(-1)).toBeLessThan(10_000);
    expect(pending.rows[0]?.['pending']).toBe(0);
  } catch (error) {
    // The gating run uses the ordinary drain and collects evidence only after an assertion fails.
    if (failureOnly) {
      try {
        for (const [index, result] of results.entries()) {
          completedResults.set(index, result);
          completed.push({ index, status: result.status });
        }
        diagnosticRows = expectedRows;
        probeTermination = receiptProbeUnavailable ? 'unavailable' : 'unreported';
        if (!receiptProbeUnavailable) classifyDiagnosticReceipts();
        checkpoint(
          receiptProbeUnavailable ? 'drain-unavailable' : 'after-drain',
          receiptProbeUnavailable ? null : references,
        );
      } catch {
        console.info('Reference failure checkpoint unavailable');
      }
    }
    throw error;
  }
}
