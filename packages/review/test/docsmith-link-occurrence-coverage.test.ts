import { describe, expect, it } from 'vitest';
import {
  evaluateDocSmithLinkOccurrenceCoverage,
  type DocSmithLinkOccurrenceCoverageInput,
} from '../src/docsmith-link-occurrence-coverage.js';

const scope = {
  installationId: 11,
  repositoryId: 22,
  headSha: 'a'.repeat(40),
};

const guideOccurrence = {
  id: 'occ-guide',
  evidenceLevel: 'static_tool' as const,
  source: { path: 'docs/guide.md', line: 14 },
  destinationId: 'dest-shared',
};

const apiOccurrence = {
  id: 'occ-api',
  evidenceLevel: 'static_tool' as const,
  source: { path: 'docs/api.md', line: 27 },
  destinationId: 'dest-shared',
};

const sharedBrokenCheck = {
  ...scope,
  checkId: 'chk-shared-1',
  source: 'static_tool' as const,
  destinationId: 'dest-shared',
  status: 'broken' as const,
};

function associationFor(
  checkId: string,
  occurrence: { id: string; source: { path: string; line: number }; destinationId: string },
) {
  return {
    ...scope,
    checkId,
    occurrenceId: occurrence.id,
    sourcePath: occurrence.source.path,
    sourceLine: occurrence.source.line,
    destinationId: occurrence.destinationId,
  };
}

describe('DocSmith link occurrence coverage', () => {
  it('projects one CI check onto repeated occurrences of the same destination across files', () => {
    const input: DocSmithLinkOccurrenceCoverageInput = {
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence, apiOccurrence],
      checks: [sharedBrokenCheck],
      associations: [
        associationFor(sharedBrokenCheck.checkId, guideOccurrence),
        associationFor(sharedBrokenCheck.checkId, apiOccurrence),
      ],
    };

    const result = evaluateDocSmithLinkOccurrenceCoverage(input);

    expect(result.cards.map((card) => card.id)).toEqual(['occ-guide', 'occ-api']);
    expect(result.cards.map((card) => card.externalLinkResults)).toEqual([
      [{ status: 'verified-broken', source: 'static_tool' }],
      [{ status: 'verified-broken', source: 'static_tool' }],
    ]);
    expect(result.cards.map((card) => card.occurrenceStatus)).toEqual(['observed', 'observed']);
    expect(result.cards.map((card) => card.evidenceLevel)).toEqual(['static_tool', 'static_tool']);
    expect(result.coverage).toEqual({
      status: 'evaluated',
      occurrenceCount: 2,
      observedOccurrences: 2,
      unobservedOccurrences: 0,
      unobservedOccurrenceIds: [],
      ignoredAssociations: 0,
      outcomes: {
        broken: 2,
        transient: 0,
        restricted: 0,
        skippedDomain: 0,
        unresolvedRedirect: 0,
        passed: 0,
      },
    });
  });

  it('cannot promote an unlinked occurrence even when a broken check shares the destination', () => {
    const result = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence, apiOccurrence],
      checks: [sharedBrokenCheck],
      associations: [associationFor(sharedBrokenCheck.checkId, guideOccurrence)],
    });

    expect(result.cards[0]?.externalLinkResults).toEqual([
      { status: 'verified-broken', source: 'static_tool' },
    ]);
    expect(result.cards[0]?.occurrenceStatus).toBe('observed');
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');

    expect(result.cards[1]?.externalLinkResults).toEqual([]);
    expect(result.cards[1]?.occurrenceStatus).toBe('unobserved');
    expect(result.cards[1]?.evidenceLevel).toBe('static_tool');
    expect(result.cards[1]?.ciEvidence).toBe(
      'No matching external link evidence for this finding.',
    );

    expect(result.coverage.observedOccurrences).toBe(1);
    expect(result.coverage.unobservedOccurrences).toBe(1);
    expect(result.coverage.unobservedOccurrenceIds).toEqual(['occ-api']);
    expect(result.coverage.outcomes.broken).toBe(1);
  });

  it('does not project an occurrence moved by one line', () => {
    const movedAssociation = {
      ...associationFor(sharedBrokenCheck.checkId, guideOccurrence),
      sourceLine: guideOccurrence.source.line + 1,
    };

    const result = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence],
      checks: [sharedBrokenCheck],
      associations: [movedAssociation],
    });

    expect(result.cards[0]?.externalLinkResults).toEqual([]);
    expect(result.cards[0]?.occurrenceStatus).toBe('unobserved');
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
    expect(result.cards[0]?.ciEvidence).toBe('No external link evidence available.');
    expect(result.summary).toBe('No external link evidence available.');
    expect(result.coverage.ignoredAssociations).toBe(1);
    expect(result.coverage.unobservedOccurrences).toBe(1);
    expect(result.coverage.outcomes.broken).toBe(0);
  });

  it('isolates a different destination sharing the same source line', () => {
    const otherDestinationOccurrence = {
      id: 'occ-guide-other-dest',
      evidenceLevel: 'static_tool' as const,
      source: { path: 'docs/guide.md', line: 14 },
      destinationId: 'dest-other',
    };

    const mismatchedDestinationAssociation = {
      ...associationFor(sharedBrokenCheck.checkId, otherDestinationOccurrence),
      destinationId: 'dest-other',
    };

    const result = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence, otherDestinationOccurrence],
      checks: [sharedBrokenCheck],
      associations: [
        associationFor(sharedBrokenCheck.checkId, guideOccurrence),
        mismatchedDestinationAssociation,
      ],
    });

    expect(result.cards[0]?.externalLinkResults).toEqual([
      { status: 'verified-broken', source: 'static_tool' },
    ]);
    expect(result.cards[0]?.occurrenceStatus).toBe('observed');

    expect(result.cards[1]?.externalLinkResults).toEqual([]);
    expect(result.cards[1]?.occurrenceStatus).toBe('unobserved');
    expect(result.cards[1]?.evidenceLevel).toBe('static_tool');

    expect(result.coverage.ignoredAssociations).toBe(1);
    expect(result.coverage.unobservedOccurrenceIds).toEqual(['occ-guide-other-dest']);
    expect(result.coverage.outcomes.broken).toBe(1);
  });

  it('separates unobserved occurrences from transient, restricted and broken outcomes', () => {
    const transientOccurrence = {
      id: 'occ-transient',
      evidenceLevel: 'static_tool' as const,
      source: { path: 'docs/transient.md', line: 3 },
      destinationId: 'dest-transient',
    };
    const restrictedOccurrence = {
      id: 'occ-restricted',
      evidenceLevel: 'static_tool' as const,
      source: { path: 'docs/restricted.md', line: 5 },
      destinationId: 'dest-restricted',
    };
    const unobservedOccurrence = {
      id: 'occ-unobserved',
      evidenceLevel: 'static_tool' as const,
      source: { path: 'docs/unobserved.md', line: 9 },
      destinationId: 'dest-unobserved',
    };
    const transientCheck = {
      ...scope,
      checkId: 'chk-transient',
      source: 'static_tool' as const,
      destinationId: 'dest-transient',
      status: 'transient-timeout' as const,
    };
    const restrictedCheck = {
      ...scope,
      checkId: 'chk-restricted',
      source: 'static_tool' as const,
      destinationId: 'dest-restricted',
      status: 'restricted-resource' as const,
    };

    const result = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [
        guideOccurrence,
        transientOccurrence,
        restrictedOccurrence,
        unobservedOccurrence,
      ],
      checks: [sharedBrokenCheck, transientCheck, restrictedCheck],
      associations: [
        associationFor(sharedBrokenCheck.checkId, guideOccurrence),
        associationFor(transientCheck.checkId, transientOccurrence),
        associationFor(restrictedCheck.checkId, restrictedOccurrence),
      ],
    });

    expect(result.coverage).toEqual({
      status: 'evaluated',
      occurrenceCount: 4,
      observedOccurrences: 3,
      unobservedOccurrences: 1,
      unobservedOccurrenceIds: ['occ-unobserved'],
      ignoredAssociations: 0,
      outcomes: {
        broken: 1,
        transient: 1,
        restricted: 1,
        skippedDomain: 0,
        unresolvedRedirect: 0,
        passed: 0,
      },
    });
    expect(result.cards.map((card) => card.occurrenceStatus)).toEqual([
      'observed',
      'observed',
      'observed',
      'unobserved',
    ]);
  });

  it('rejects stale scope on checks and associations', () => {
    for (const stale of [
      { headSha: 'b'.repeat(40) },
      { repositoryId: 99 },
      { installationId: 88 },
    ]) {
      expect(() =>
        evaluateDocSmithLinkOccurrenceCoverage({
          scope,
          inventoryAvailable: true,
          occurrences: [guideOccurrence],
          checks: [{ ...sharedBrokenCheck, ...stale }],
          associations: [associationFor(sharedBrokenCheck.checkId, guideOccurrence)],
        }),
      ).toThrow(/scope mismatch/);

      expect(() =>
        evaluateDocSmithLinkOccurrenceCoverage({
          scope,
          inventoryAvailable: true,
          occurrences: [guideOccurrence],
          checks: [sharedBrokenCheck],
          associations: [
            { ...associationFor(sharedBrokenCheck.checkId, guideOccurrence), ...stale },
          ],
        }),
      ).toThrow(/scope mismatch/);
    }
  });

  it('ignores dangling associations referencing unknown checks or occurrences', () => {
    const result = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence],
      checks: [sharedBrokenCheck],
      associations: [
        {
          ...associationFor('chk-missing', guideOccurrence),
        },
        {
          ...associationFor(sharedBrokenCheck.checkId, {
            id: 'occ-missing',
            source: { path: 'docs/missing.md', line: 1 },
            destinationId: 'dest-shared',
          }),
        },
      ],
    });

    expect(result.cards[0]?.occurrenceStatus).toBe('unobserved');
    expect(result.cards[0]?.externalLinkResults).toEqual([]);
    expect(result.coverage.ignoredAssociations).toBe(2);
    expect(result.coverage.unobservedOccurrences).toBe(1);
    expect(result.coverage.outcomes.broken).toBe(0);
  });

  it('reports unavailable inventory as unknown and rejects checks or associations', () => {
    const unavailable = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: false,
      occurrences: [guideOccurrence],
      checks: [],
      associations: [],
    });

    expect(unavailable.summary).toBe('External link evidence availability is unknown.');
    expect(unavailable.cards[0]?.ciEvidence).toBe(
      'External link evidence availability is unknown.',
    );
    expect(unavailable.cards[0]?.externalLinkResults).toEqual([
      { status: 'inventory-unavailable' },
    ]);
    expect(unavailable.cards[0]?.occurrenceStatus).toBe('inventory-unavailable');
    expect(unavailable.coverage.status).toBe('inventory-unavailable');
    expect(unavailable.coverage.unobservedOccurrences).toBe(0);

    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: false,
        occurrences: [guideOccurrence],
        checks: [sharedBrokenCheck],
        associations: [],
      }),
    ).toThrow(/unavailable/);

    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: false,
        occurrences: [guideOccurrence],
        checks: [],
        associations: [associationFor(sharedBrokenCheck.checkId, guideOccurrence)],
      }),
    ).toThrow(/unavailable/);
  });

  it('keeps empty cards and summary in agreement', () => {
    const emptyWithOccurrences = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [guideOccurrence],
      checks: [],
      associations: [],
    });

    expect(emptyWithOccurrences.summary).toBe('No external link evidence available.');
    expect(emptyWithOccurrences.cards[0]?.ciEvidence).toBe('No external link evidence available.');
    expect(emptyWithOccurrences.cards[0]?.externalLinkResults).toEqual([]);
    expect(emptyWithOccurrences.cards[0]?.occurrenceStatus).toBe('unobserved');
    expect(emptyWithOccurrences.coverage.status).toBe('empty');
    expect(emptyWithOccurrences.coverage.unobservedOccurrences).toBe(1);

    const completelyEmpty = evaluateDocSmithLinkOccurrenceCoverage({
      scope,
      inventoryAvailable: true,
      occurrences: [],
      checks: [],
      associations: [],
    });

    expect(completelyEmpty.cards).toEqual([]);
    expect(completelyEmpty.summary).toBe('No external link evidence available.');
    expect(completelyEmpty.coverage.status).toBe('empty');
    expect(completelyEmpty.coverage.occurrenceCount).toBe(0);
    expect(completelyEmpty.coverage.unobservedOccurrences).toBe(0);
  });

  it('rejects duplicate identifiers and raw URL or response fields', () => {
    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: true,
        occurrences: [guideOccurrence, guideOccurrence],
        checks: [],
        associations: [],
      }),
    ).toThrow(/duplicate occurrence id/);

    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: true,
        occurrences: [guideOccurrence],
        checks: [sharedBrokenCheck, sharedBrokenCheck],
        associations: [],
      }),
    ).toThrow(/duplicate check id/);

    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: true,
        occurrences: [guideOccurrence],
        checks: [{ ...sharedBrokenCheck, url: 'https://example.test/doc' }],
        associations: [],
      } as never),
    ).toThrow();

    expect(() =>
      evaluateDocSmithLinkOccurrenceCoverage({
        scope,
        inventoryAvailable: true,
        occurrences: [guideOccurrence],
        checks: [sharedBrokenCheck],
        associations: [
          {
            ...associationFor(sharedBrokenCheck.checkId, guideOccurrence),
            responseBody: 'secret',
          },
        ],
      } as never),
    ).toThrow();
  });
});
