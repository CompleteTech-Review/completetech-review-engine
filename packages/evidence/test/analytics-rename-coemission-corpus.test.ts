import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsPropertyRenameCollisions,
  type AnalyticsPropertyEmissionInventory,
  type AnalyticsPropertyMapping,
  type AnalyticsPropertyRenameCollision,
  type AnalyticsPropertyRenameCollisionDiagnostic,
} from '../src/analytics-property-rename-collision.js';

type SupportedLabel = Omit<AnalyticsPropertyRenameCollision, 'evidenceLevel'>;
type DiagnosticLabel =
  Exclude<
    AnalyticsPropertyRenameCollisionDiagnostic,
    { code: 'incomplete-inputs' }
  > extends infer Item
    ? Item extends { evidenceLevel: 'model_inferred' }
      ? Omit<Item, 'evidenceLevel'>
      : never
    : never;
type Replay = {
  complete: boolean;
  mappings: AnalyticsPropertyMapping[];
  emissions: AnalyticsPropertyEmissionInventory[];
};
type Case = {
  id: string;
  description: string;
  before: Replay;
  after: Replay;
  expectedBefore: SupportedLabel[];
  expectedAfter: SupportedLabel[];
  expectedDiagnosticsBefore: DiagnosticLabel[];
  expectedDiagnosticsAfter: DiagnosticLabel[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/analytics-rename-coemission-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'rename-collapses-coemitted-checkout-values',
  'moving-property-to-separate-call-removes-collision',
  'missing-and-contradictory-mappings-remain-diagnostics',
];

function collisionIdentity(item: SupportedLabel): string {
  return JSON.stringify([
    item.event,
    item.path,
    item.line,
    item.destinationProperty,
    item.sourceProperties,
  ]);
}

function diagnosticIdentity(item: DiagnosticLabel): string {
  return JSON.stringify(
    item.code === 'missing-mapping'
      ? [item.code, item.event, item.path, item.line, item.sourceProperty]
      : [item.code, item.event, item.sourceProperty],
  );
}

function score<T>(actual: readonly T[], expected: readonly T[], identity: (item: T) => string) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function supported(result: ReturnType<typeof compareAnalyticsPropertyRenameCollisions>) {
  return result.collisions.map(({ evidenceLevel: _evidenceLevel, ...label }) => label);
}

function diagnostics(result: ReturnType<typeof compareAnalyticsPropertyRenameCollisions>) {
  return result.diagnostics
    .filter(
      (item): item is Exclude<typeof item, { code: 'incomplete-inputs' }> =>
        item.code !== 'incomplete-inputs',
    )
    .map(({ evidenceLevel: _evidenceLevel, ...label }) => label as DiagnosticLabel);
}

describe('JourneyWise analytics rename co-emission corpus v1', () => {
  it('replays paired caller inventories and matches independent labels one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualCollisions: SupportedLabel[] = [];
    const expectedCollisions: SupportedLabel[] = [];
    const actualDiagnostics: DiagnosticLabel[] = [];
    const expectedDiagnostics: DiagnosticLabel[] = [];
    for (const item of corpus.cases) {
      const eventNames = (replay: Replay) =>
        [...new Set(replay.emissions.map(({ event }) => event))].sort();
      expect(eventNames(item.before), `${item.id}: old event names`).toEqual(
        eventNames(item.after),
      );
      const before = compareAnalyticsPropertyRenameCollisions(item.before);
      const after = compareAnalyticsPropertyRenameCollisions(item.after);
      expect(before.status, `${item.id}: old replay`).toBe(
        item.expectedDiagnosticsBefore.length ? 'inconclusive' : 'complete',
      );
      expect(after.status, `${item.id}: revised replay`).toBe(
        item.expectedDiagnosticsAfter.length ? 'inconclusive' : 'complete',
      );
      const oldCollisions = supported(before);
      const newCollisions = supported(after);
      const oldDiagnostics = diagnostics(before);
      const newDiagnostics = diagnostics(after);
      expect(
        score(oldCollisions, item.expectedBefore, collisionIdentity),
        `${item.id}: old collisions`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(newCollisions, item.expectedAfter, collisionIdentity),
        `${item.id}: revised collisions`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(oldDiagnostics, item.expectedDiagnosticsBefore, diagnosticIdentity),
        `${item.id}: old diagnostics`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(newDiagnostics, item.expectedDiagnosticsAfter, diagnosticIdentity),
        `${item.id}: revised diagnostics`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      actualCollisions.push(...oldCollisions, ...newCollisions);
      expectedCollisions.push(...item.expectedBefore, ...item.expectedAfter);
      actualDiagnostics.push(...oldDiagnostics, ...newDiagnostics);
      expectedDiagnostics.push(...item.expectedDiagnosticsBefore, ...item.expectedDiagnosticsAfter);
    }

    expect(score(actualCollisions, expectedCollisions, collisionIdentity)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(actualDiagnostics, expectedDiagnostics, diagnosticIdentity)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('fails exact scoring for a missed collision or a spurious location', () => {
    const expected: SupportedLabel[] = [
      {
        event: 'checkout',
        sourceProperties: ['legacy_user', 'user_id'],
        destinationProperty: 'user_id',
        path: 'src/checkout.ts',
        line: 42,
      },
    ];
    const missed = score([], expected, collisionIdentity);
    const spurious = score([{ ...expected[0]!, line: 43 }], expected, collisionIdentity);
    expect(missed).toMatchObject({ falsePositives: 0, misses: 1, precision: null, recall: 0 });
    expect(spurious).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
