import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  admitSpectralJsonObservations,
  type SpectralJsonObservation,
} from '../src/spectral-json-admission.js';
import {
  compareSpectralPropertyLocations,
  SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION,
  type SpectralPropertyLocationDeltaResult,
  type SpectralPropertyLocationFinding,
} from '../src/spectral-property-location-delta.js';

const TOOL_VERSION = '6.14.1';
const RULESET_REVISION = 'apishield-spectral-rev-1';
const BEFORE_ROOT = '/checkouts/rev-base';
const AFTER_ROOT = '/checkouts/rev-head';
const REVIEWED_DOCUMENTS = ['specs/orders.yaml', 'specs/billing.yaml', 'specs/clean.yaml'] as const;

interface ReplayCase {
  readonly id: string;
  readonly beforeRoot: string;
  readonly afterRoot: string;
  readonly beforeComplete: boolean;
  readonly afterComplete: boolean;
  readonly beforeChangedFiles: readonly ChangedFile[];
  readonly afterChangedFiles: readonly ChangedFile[];
  readonly beforeObservations: readonly SpectralJsonObservation[];
  readonly afterObservations: readonly SpectralJsonObservation[];
  readonly expectedStatus: 'complete' | 'incomplete';
  readonly expectedIncompleteSides: readonly ('before' | 'after')[];
  readonly expectedFindings: readonly SpectralPropertyLocationFinding[];
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly extras: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const staticEvidence = {
  evidenceLevel: 'static_tool' as const,
  evidence: { source: 'static_tool' as const, tier: 0 as const },
};

function obs(
  root: string,
  document: (typeof REVIEWED_DOCUMENTS)[number],
  code: string,
  path: readonly (string | number)[],
  range: {
    readonly start: { readonly line: number; readonly character: number };
    readonly end: { readonly line: number; readonly character: number };
  },
  severity: number,
): SpectralJsonObservation {
  return {
    source: `${root}/${document}`,
    code,
    path,
    range,
    severity,
  };
}

function replayCase(item: ReplayCase): SpectralPropertyLocationDeltaResult {
  const beforeAdmission = admitSpectralJsonObservations(
    REVIEWED_DOCUMENTS,
    TOOL_VERSION,
    item.beforeObservations,
    item.beforeChangedFiles,
    item.beforeRoot,
  );
  const afterAdmission = admitSpectralJsonObservations(
    REVIEWED_DOCUMENTS,
    TOOL_VERSION,
    item.afterObservations,
    item.afterChangedFiles,
    item.afterRoot,
  );
  return compareSpectralPropertyLocations({
    before: {
      toolVersion: TOOL_VERSION,
      rulesetRevision: RULESET_REVISION,
      complete: item.beforeComplete,
      admission: beforeAdmission,
    },
    after: {
      toolVersion: TOOL_VERSION,
      rulesetRevision: RULESET_REVISION,
      complete: item.afterComplete,
      admission: afterAdmission,
    },
  });
}

function canonicalFinding(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalFinding(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalFinding(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreFindings(
  actual: readonly SpectralPropertyLocationFinding[],
  expected: readonly SpectralPropertyLocationFinding[],
): ScoreSummary {
  const remaining = [...expected];
  let truePositives = 0;

  for (const finding of actual) {
    const matchIndex = remaining.findIndex(
      (candidate) => canonicalFinding(candidate) === canonicalFinding(finding),
    );
    if (matchIndex !== -1) {
      truePositives++;
      remaining.splice(matchIndex, 1);
    }
  }

  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

const SHARED_TAGS_PATH = ['components', 'schemas', 'Order', 'properties', 'tags'] as const;

const SYNTHETIC_CORPUS: readonly ReplayCase[] = [
  {
    id: 'multi-doc-same-rule-move-past-occurrence-one-severity-change',
    beforeRoot: BEFORE_ROOT,
    afterRoot: AFTER_ROOT,
    beforeComplete: true,
    afterComplete: true,
    beforeChangedFiles: [],
    afterChangedFiles: [
      { path: 'specs/orders.yaml', lines: [{ start: 18, end: 22 }] },
      { path: 'specs/billing.yaml', lines: [{ start: 1, end: 3 }] },
    ],
    beforeObservations: [
      obs(
        BEFORE_ROOT,
        'specs/orders.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 3, character: 2 }, end: { line: 3, character: 14 } },
        1,
      ),
      obs(
        BEFORE_ROOT,
        'specs/orders.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 11, character: 2 }, end: { line: 11, character: 14 } },
        1,
      ),
      obs(
        BEFORE_ROOT,
        'specs/billing.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 7, character: 4 }, end: { line: 7, character: 18 } },
        2,
      ),
    ],
    afterObservations: [
      obs(
        AFTER_ROOT,
        'specs/orders.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 11, character: 2 }, end: { line: 11, character: 14 } },
        1,
      ),
      obs(
        AFTER_ROOT,
        'specs/orders.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 19, character: 2 }, end: { line: 19, character: 14 } },
        0,
      ),
      obs(
        AFTER_ROOT,
        'specs/billing.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 7, character: 4 }, end: { line: 7, character: 18 } },
        2,
      ),
    ],
    expectedStatus: 'complete',
    expectedIncompleteSides: [],
    expectedFindings: [
      {
        status: 'unchanged',
        document: 'specs/billing.yaml',
        rule: 'oas3-schema',
        propertyPath: [...SHARED_TAGS_PATH],
        before: {
          severity: 2,
          location: {
            path: 'specs/billing.yaml',
            start: { line: 8, column: 5 },
            end: { line: 8, column: 19 },
          },
          change: 'unchanged_file',
        },
        after: {
          severity: 2,
          location: {
            path: 'specs/billing.yaml',
            start: { line: 8, column: 5 },
            end: { line: 8, column: 19 },
          },
          change: 'changed_file',
        },
        ...staticEvidence,
      },
      {
        status: 'moved_and_severity_changed',
        document: 'specs/orders.yaml',
        rule: 'oas3-schema',
        propertyPath: [...SHARED_TAGS_PATH],
        before: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 4, column: 3 },
            end: { line: 4, column: 15 },
          },
          change: 'unchanged_file',
        },
        after: {
          severity: 0,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 20, column: 3 },
            end: { line: 20, column: 15 },
          },
          change: 'changed_line',
        },
        ...staticEvidence,
      },
      {
        status: 'unchanged',
        document: 'specs/orders.yaml',
        rule: 'oas3-schema',
        propertyPath: [...SHARED_TAGS_PATH],
        before: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 12, column: 3 },
            end: { line: 12, column: 15 },
          },
          change: 'unchanged_file',
        },
        after: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 12, column: 3 },
            end: { line: 12, column: 15 },
          },
          change: 'changed_file',
        },
        ...staticEvidence,
      },
    ],
  },
  {
    id: 'string-key-resembling-array-index',
    beforeRoot: BEFORE_ROOT,
    afterRoot: AFTER_ROOT,
    beforeComplete: true,
    afterComplete: true,
    beforeChangedFiles: [],
    afterChangedFiles: [{ path: 'specs/orders.yaml', lines: [{ start: 6, end: 6 }] }],
    beforeObservations: [
      obs(
        BEFORE_ROOT,
        'specs/orders.yaml',
        'oas3-valid-media-example',
        ['paths', '/orders', 'get', 'parameters', 0, 'name'],
        { start: { line: 5, character: 4 }, end: { line: 5, character: 12 } },
        1,
      ),
    ],
    afterObservations: [
      obs(
        AFTER_ROOT,
        'specs/orders.yaml',
        'oas3-valid-media-example',
        ['paths', '/orders', 'get', 'parameters', '0', 'name'],
        { start: { line: 5, character: 4 }, end: { line: 5, character: 12 } },
        1,
      ),
    ],
    expectedStatus: 'complete',
    expectedIncompleteSides: [],
    expectedFindings: [
      {
        status: 'removed',
        document: 'specs/orders.yaml',
        rule: 'oas3-valid-media-example',
        propertyPath: ['paths', '/orders', 'get', 'parameters', 0, 'name'],
        before: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 6, column: 5 },
            end: { line: 6, column: 13 },
          },
          change: 'unchanged_file',
        },
        after: null,
        ...staticEvidence,
      },
      {
        status: 'added',
        document: 'specs/orders.yaml',
        rule: 'oas3-valid-media-example',
        propertyPath: ['paths', '/orders', 'get', 'parameters', '0', 'name'],
        before: null,
        after: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 6, column: 5 },
            end: { line: 6, column: 13 },
          },
          change: 'changed_line',
        },
        ...staticEvidence,
      },
    ],
  },
  {
    id: 'identical-rule-cross-document-no-credit-shift',
    beforeRoot: BEFORE_ROOT,
    afterRoot: AFTER_ROOT,
    beforeComplete: true,
    afterComplete: true,
    beforeChangedFiles: [],
    afterChangedFiles: [{ path: 'specs/billing.yaml', lines: [{ start: 1, end: 10 }] }],
    beforeObservations: [
      obs(
        BEFORE_ROOT,
        'specs/orders.yaml',
        'operation-tag-defined',
        ['paths', '/items', 'get'],
        { start: { line: 2, character: 0 }, end: { line: 2, character: 9 } },
        1,
      ),
      obs(
        BEFORE_ROOT,
        'specs/billing.yaml',
        'operation-tag-defined',
        ['paths', '/items', 'get'],
        { start: { line: 2, character: 0 }, end: { line: 2, character: 9 } },
        1,
      ),
    ],
    afterObservations: [
      obs(
        AFTER_ROOT,
        'specs/orders.yaml',
        'operation-tag-defined',
        ['paths', '/items', 'get'],
        { start: { line: 2, character: 0 }, end: { line: 2, character: 9 } },
        1,
      ),
    ],
    expectedStatus: 'complete',
    expectedIncompleteSides: [],
    expectedFindings: [
      {
        status: 'removed',
        document: 'specs/billing.yaml',
        rule: 'operation-tag-defined',
        propertyPath: ['paths', '/items', 'get'],
        before: {
          severity: 1,
          location: {
            path: 'specs/billing.yaml',
            start: { line: 3, column: 1 },
            end: { line: 3, column: 10 },
          },
          change: 'unchanged_file',
        },
        after: null,
        ...staticEvidence,
      },
      {
        status: 'unchanged',
        document: 'specs/orders.yaml',
        rule: 'operation-tag-defined',
        propertyPath: ['paths', '/items', 'get'],
        before: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 3, column: 1 },
            end: { line: 3, column: 10 },
          },
          change: 'unchanged_file',
        },
        after: {
          severity: 1,
          location: {
            path: 'specs/orders.yaml',
            start: { line: 3, column: 1 },
            end: { line: 3, column: 10 },
          },
          change: 'unchanged_file',
        },
        ...staticEvidence,
      },
    ],
  },
  {
    id: 'retained-clean-document-only',
    beforeRoot: BEFORE_ROOT,
    afterRoot: AFTER_ROOT,
    beforeComplete: true,
    afterComplete: true,
    beforeChangedFiles: [],
    afterChangedFiles: [{ path: 'specs/clean.yaml', lines: [{ start: 1, end: 5 }] }],
    beforeObservations: [],
    afterObservations: [],
    expectedStatus: 'complete',
    expectedIncompleteSides: [],
    expectedFindings: [],
  },
  {
    id: 'truncated-observation-set-incomplete-evidence',
    beforeRoot: BEFORE_ROOT,
    afterRoot: AFTER_ROOT,
    beforeComplete: true,
    afterComplete: false,
    beforeChangedFiles: [],
    afterChangedFiles: [{ path: 'specs/orders.yaml', lines: [{ start: 1, end: 10 }] }],
    beforeObservations: [
      obs(
        BEFORE_ROOT,
        'specs/orders.yaml',
        'oas3-schema',
        SHARED_TAGS_PATH,
        { start: { line: 3, character: 2 }, end: { line: 3, character: 14 } },
        1,
      ),
    ],
    afterObservations: [],
    expectedStatus: 'incomplete',
    expectedIncompleteSides: ['after'],
    expectedFindings: [],
  },
];

describe('APIShield Spectral property replay corpus', () => {
  it('scores exact findings one-to-one on complete cases separately from incomplete evidence', () => {
    let completeTotals = { truePositives: 0, extras: 0, misses: 0 };
    let completeCases = 0;
    let incompleteCases = 0;

    for (const item of SYNTHETIC_CORPUS) {
      const result = replayCase(item);
      expect(result.validatorVersion).toBe(SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION);
      expect(result.toolVersion).toBe(TOOL_VERSION);
      expect(result.rulesetRevision).toBe(RULESET_REVISION);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);
      expect(result.incompleteSides, `${item.id}: incompleteSides`).toEqual(
        item.expectedIncompleteSides,
      );

      if (result.status === 'incomplete') {
        expect(result.findings, `${item.id}: incomplete findings`).toEqual([]);
        incompleteCases++;
        continue;
      }

      completeCases++;
      const measured = scoreFindings(result.findings, item.expectedFindings);
      expect(measured.extras, `${item.id}: extra findings`).toBe(0);
      expect(measured.misses, `${item.id}: missed findings`).toBe(0);
      completeTotals = {
        truePositives: completeTotals.truePositives + measured.truePositives,
        extras: completeTotals.extras + measured.extras,
        misses: completeTotals.misses + measured.misses,
      };
    }

    const localPrecision =
      completeTotals.truePositives / (completeTotals.truePositives + completeTotals.extras);
    const localRecall =
      completeTotals.truePositives / (completeTotals.truePositives + completeTotals.misses);

    console.info('APIShield Spectral property replay local scores', {
      completeCases,
      ...completeTotals,
      precision: localPrecision,
      recall: localRecall,
      incompleteCases,
    });

    expect(completeCases).toBe(4);
    expect(incompleteCases).toBe(1);
    expect(completeTotals).toEqual({ truePositives: 7, extras: 0, misses: 0 });
    expect(localPrecision).toBe(1);
    expect(localRecall).toBe(1);
  });

  it('produces identical attribution when report order is reversed', () => {
    const multiDocCases = SYNTHETIC_CORPUS.filter(
      (item) =>
        item.id === 'multi-doc-same-rule-move-past-occurrence-one-severity-change' ||
        item.id === 'identical-rule-cross-document-no-credit-shift',
    );
    expect(multiDocCases).toHaveLength(2);

    for (const item of multiDocCases) {
      const forward = replayCase(item);
      const reversed = replayCase({
        ...item,
        beforeObservations: [...item.beforeObservations].reverse(),
        afterObservations: [...item.afterObservations].reverse(),
      });

      expect(reversed).toEqual(forward);
      expect(scoreFindings(reversed.findings, item.expectedFindings)).toEqual({
        truePositives: item.expectedFindings.length,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('counts a wrong physical coordinate as one miss and one extra', () => {
    const singleCase: ReplayCase = {
      id: 'wrong-location-control',
      beforeRoot: BEFORE_ROOT,
      afterRoot: AFTER_ROOT,
      beforeComplete: true,
      afterComplete: true,
      beforeChangedFiles: [],
      afterChangedFiles: [{ path: 'specs/orders.yaml', lines: [{ start: 1, end: 10 }] }],
      beforeObservations: [
        obs(
          BEFORE_ROOT,
          'specs/orders.yaml',
          'oas3-schema',
          ['paths', '/orders', 'get', 'parameters', '0', 'name'],
          { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
          1,
        ),
      ],
      afterObservations: [
        obs(
          AFTER_ROOT,
          'specs/orders.yaml',
          'oas3-schema',
          ['paths', '/orders', 'get', 'parameters', '0', 'name'],
          { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
          1,
        ),
      ],
      expectedStatus: 'complete',
      expectedIncompleteSides: [],
      expectedFindings: [],
    };

    const result = replayCase(singleCase);
    expect(result.findings).toHaveLength(1);
    const actualFinding = result.findings[0]!;

    // Verify once-converted physical coordinates (0-based line 4, char 2 -> 1-based line 5, col 3).
    expect(actualFinding.after?.location).toEqual({
      path: 'specs/orders.yaml',
      start: { line: 5, column: 3 },
      end: { line: 5, column: 11 },
    });

    // Control label with line shifted by +1 (simulating a double conversion error).
    const wrongLocationLabel: SpectralPropertyLocationFinding = {
      ...actualFinding,
      after: {
        ...actualFinding.after!,
        location: {
          ...actualFinding.after!.location,
          start: { line: 6, column: 3 },
          end: { line: 6, column: 11 },
        },
      },
    };

    expect(scoreFindings(result.findings, [wrongLocationLabel])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    // Control label replacing string key '0' with numeric index 0 also yields a miss and an extra.
    const wrongPropertyTypeLabel: SpectralPropertyLocationFinding = {
      ...actualFinding,
      propertyPath: ['paths', '/orders', 'get', 'parameters', 0, 'name'],
    };

    expect(scoreFindings(result.findings, [wrongPropertyTypeLabel])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
