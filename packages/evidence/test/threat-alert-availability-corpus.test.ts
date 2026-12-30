import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  ingestHeadScanningAlerts,
  type AlertIngestionResult,
  type AlertPage,
  type AlertScope,
} from '../src/head-scanning-alerts.js';
import type { TrustedToolProvenance } from '../src/sarif.js';
import {
  projectThreatCiAvailability,
  type ThreatCiAvailability,
} from '../src/threat-ci-availability.js';

interface CorpusAlert {
  readonly headSha: string;
  readonly alertNumber: number;
  readonly toolId: string;
  readonly ruleId: string;
  readonly message: string;
  readonly severity: 'error' | 'warning' | 'note' | 'none';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

interface CorpusPage {
  readonly alerts: readonly CorpusAlert[];
  readonly next: string | null;
}

interface CorpusCase {
  readonly id: string;
  readonly sequence: number;
  readonly description: string;
  readonly headSha: string;
  readonly permissionSecurity: 'read' | 'write' | 'none' | null;
  readonly carriedFromCaseId?: string;
  readonly pages: readonly CorpusPage[];
  readonly expected: {
    readonly ingestionStatus: AlertIngestionResult['status'];
    readonly availability: ThreatCiAvailability;
    readonly card: string;
    readonly summary: string;
    readonly retainedAlertNumbers?: readonly number[];
    readonly recognizedAlertNumbers?: readonly number[];
    readonly sourceReads: number;
  };
}

interface Corpus {
  readonly version: number;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly provenance: Readonly<Record<string, TrustedToolProvenance>>;
  readonly cases: readonly CorpusCase[];
}

interface ClassificationLabel {
  readonly id: string;
  readonly availability: ThreatCiAvailability;
  readonly card: string;
  readonly summary: string;
}

interface Score {
  readonly truePositives: number;
  readonly extras: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/threat-alert-availability-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const recognizedTools = new Set(['codeql', 'owasp-zap']);

const requiredCaseIds = [
  'head-01-later-page-codeql',
  'head-02-duplicate-delivery-zap',
  'head-03-correction-clears-prior',
  'head-04-stale-only-recognized-tools',
  'head-05-unrelated-tools-only',
  'head-06-complete-empty',
  'head-07-interrupted-after-positive',
  'head-08-permission-unavailable',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  const sequences = corpus.cases.map((item) => item.sequence);
  expect(sequences).toEqual(corpus.cases.map((_, idx) => idx + 1));
  return corpus;
}

function classificationKey(item: ClassificationLabel): string {
  return JSON.stringify([item.id, item.availability, item.card, item.summary]);
}

function scoreOneToOne(expectedKeys: readonly string[], actualKeys: readonly string[]): Score {
  const remaining = [...expectedKeys];
  let truePositives = 0;
  for (const key of actualKeys) {
    const index = remaining.indexOf(key);
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actualKeys.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actualKeys.length > 0 ? truePositives / actualKeys.length : null,
    recall: expectedKeys.length > 0 ? truePositives / expectedKeys.length : null,
  };
}

function scoreClassifications(
  expected: readonly ClassificationLabel[],
  actual: readonly ClassificationLabel[],
): Score {
  return scoreOneToOne(expected.map(classificationKey), actual.map(classificationKey));
}

function scoreOutcome(
  outcome: ThreatCiAvailability,
  expected: readonly ClassificationLabel[],
  actual: readonly ClassificationLabel[],
): Score {
  return scoreOneToOne(
    expected.filter((item) => item.availability === outcome).map((item) => item.id),
    actual.filter((item) => item.availability === outcome).map((item) => item.id),
  );
}

async function replayCase(corpus: Corpus, item: CorpusCase) {
  const scope: AlertScope = {
    installationId: corpus.installationId,
    repositoryId: corpus.repositoryId,
    headSha: item.headSha,
  };
  const permission =
    item.permissionSecurity === null ? null : { ...scope, security: item.permissionSecurity };

  let pageIndex = 0;
  const read = vi.fn(async (requestedScope: AlertScope): Promise<AlertPage> => {
    expect(requestedScope).toEqual(scope);
    const page = item.pages[pageIndex++];
    if (!page) throw new Error(`${item.id}: unexpected extra page read at index ${pageIndex - 1}`);
    return {
      ...scope,
      alerts: page.alerts.map((alert) => ({
        installationId: corpus.installationId,
        repositoryId: corpus.repositoryId,
        ...alert,
      })),
      next: page.next,
    };
  });

  const snapshot = await ingestHeadScanningAlerts({
    scope,
    permission,
    source: { read },
    toolProvenance: (toolId) => {
      const entry = corpus.provenance[toolId];
      if (!entry) throw new Error(`${item.id}: missing provenance for tool ${toolId}`);
      return entry;
    },
  });

  const projection = projectThreatCiAvailability(scope, snapshot);
  return { scope, snapshot, projection, read };
}

describe('ThreatSentinel alert availability corpus v1', () => {
  it('replays every synthetic head through ingestion and projection with exact card and summary scores', async () => {
    const corpus = loadCorpus();
    const expectedLabels: ClassificationLabel[] = [];
    const actualLabels: ClassificationLabel[] = [];
    const snapshotsById = new Map<string, AlertIngestionResult>();
    const scopesById = new Map<string, AlertScope>();

    for (const item of corpus.cases) {
      const { scope, snapshot, projection, read } = await replayCase(corpus, item);
      snapshotsById.set(item.id, snapshot);
      scopesById.set(item.id, scope);

      expect(read, `${item.id}: source read count`).toHaveBeenCalledTimes(
        item.expected.sourceReads,
      );
      expect(snapshot.status, `${item.id}: ingestion status`).toBe(item.expected.ingestionStatus);

      if (snapshot.status === 'complete') {
        const retained = snapshot.alerts.map((entry) => entry.identity.alertNumber);
        const recognized = snapshot.alerts
          .filter((entry) => recognizedTools.has(entry.identity.toolId))
          .map((entry) => entry.identity.alertNumber);
        expect(retained, `${item.id}: retained alert numbers`).toEqual(
          item.expected.retainedAlertNumbers,
        );
        expect(recognized, `${item.id}: recognized alert numbers`).toEqual(
          item.expected.recognizedAlertNumbers,
        );
      }

      // Raw report messages must never leak into either user-facing output.
      for (const page of item.pages) {
        for (const alert of page.alerts) {
          expect(projection.card).not.toContain(alert.message);
          expect(projection.summary).not.toContain(alert.message);
        }
      }

      expect(projection.availability, `${item.id}: availability`).toBe(item.expected.availability);
      expect(projection.card, `${item.id}: card`).toBe(item.expected.card);
      expect(projection.summary, `${item.id}: summary`).toBe(item.expected.summary);

      expectedLabels.push({
        id: item.id,
        availability: item.expected.availability,
        card: item.expected.card,
        summary: item.expected.summary,
      });
      actualLabels.push({
        id: item.id,
        availability: projection.availability,
        card: projection.card,
        summary: projection.summary,
      });
    }

    const overall = scoreClassifications(expectedLabels, actualLabels);
    const recognizedAvailability = scoreOutcome('available', expectedLabels, actualLabels);
    const unknownCoverage = scoreOutcome('unknown', expectedLabels, actualLabels);

    console.info('threat-alert-availability-corpus-v1 scores', {
      overall,
      recognizedAvailability,
      unknownCoverage,
    });

    expect(overall).toEqual({
      truePositives: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(recognizedAvailability).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCoverage).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Carrying the previous head's snapshot onto the correction head is rejected by scope binding.
    const correction = corpus.cases.find((item) => item.id === 'head-03-correction-clears-prior');
    expect(correction?.carriedFromCaseId).toBe('head-02-duplicate-delivery-zap');
    const priorSnapshot = snapshotsById.get(correction!.carriedFromCaseId!);
    const correctionScope = scopesById.get(correction!.id);
    expect(priorSnapshot?.status).toBe('complete');
    expect(() => projectThreatCiAvailability(correctionScope!, priorSnapshot!)).toThrow();
  });

  it('catches stale carry-forward false positives, duplicate actuals, and changed hand labels', async () => {
    const corpus = loadCorpus();
    const expectedLabels: ClassificationLabel[] = corpus.cases.map((item) => ({
      id: item.id,
      availability: item.expected.availability,
      card: item.expected.card,
      summary: item.expected.summary,
    }));

    const actualLabels: ClassificationLabel[] = [];
    for (const item of corpus.cases) {
      const { projection } = await replayCase(corpus, item);
      actualLabels.push({
        id: item.id,
        availability: projection.availability,
        card: projection.card,
        summary: projection.summary,
      });
    }

    // Carrying head-02's available result onto the correction head produces 1 false positive.
    const carriedLabels = actualLabels.map((item) =>
      item.id === 'head-03-correction-clears-prior'
        ? {
            ...item,
            availability: 'available' as const,
            card: 'ThreatSentinel CI observations are available.',
            summary: 'ThreatSentinel CI observations are available.',
          }
        : item,
    );
    expect(scoreOutcome('available', expectedLabels, carriedLabels)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    expect(scoreOutcome('unknown', expectedLabels, carriedLabels)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Changing one hand label proves exact classification and outcome scoring catch drift.
    const driftedLabels = expectedLabels.map((item) =>
      item.id === 'head-07-interrupted-after-positive'
        ? {
            ...item,
            availability: 'available' as const,
            card: 'ThreatSentinel CI observations are available.',
            summary: 'ThreatSentinel CI observations are available.',
          }
        : item,
    );
    expect(scoreClassifications(driftedLabels, actualLabels)).toEqual({
      truePositives: 7,
      extras: 1,
      misses: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });
    expect(scoreOutcome('available', driftedLabels, actualLabels)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
    expect(scoreOutcome('unknown', driftedLabels, actualLabels)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });

    // Duplicate actual entries cannot consume the same hand label twice.
    const duplicated = [...actualLabels, actualLabels[0]!];
    expect(scoreClassifications(expectedLabels, duplicated)).toEqual({
      truePositives: 8,
      extras: 1,
      misses: 0,
      precision: 8 / 9,
      recall: 1,
    });
    expect(scoreOutcome('available', expectedLabels, duplicated)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
