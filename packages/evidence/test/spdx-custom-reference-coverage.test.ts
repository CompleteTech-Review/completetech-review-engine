import { describe, expect, it } from 'vitest';
import {
  SPDX_CUSTOM_REFERENCE_COVERAGE_VERSION,
  evaluateSpdxCustomReferenceCoverage,
  type SpdxCustomReferenceCoverageInput,
  type SpdxExtractedLicenseRecord,
  type SpdxCustomReferenceObservation,
} from '../src/spdx-custom-reference-coverage.js';

const baseInput = (): SpdxCustomReferenceCoverageInput => ({
  observations: [
    {
      name: 'widget',
      version: '1.0.0',
      documentId: 'https://example.org/spdx/app-1',
      reference: 'LicenseRef-Proprietary-1',
    } satisfies SpdxCustomReferenceObservation,
  ],
  extractedLicenses: [
    {
      documentId: 'https://example.org/spdx/app-1',
      licenseId: 'LicenseRef-Proprietary-1',
      extractedTextDigest: 'sha256:aaaa',
      name: 'Proprietary Notice 1',
    } satisfies SpdxExtractedLicenseRecord,
  ],
  inventoryComplete: true,
  provenance: { origin: 'executed', tool: 'spdx-decoder', version: '2.3.0' },
});

function evaluateOne(reference: string, overrides: Partial<SpdxCustomReferenceCoverageInput> = {}) {
  const input = baseInput();
  return evaluateSpdxCustomReferenceCoverage({
    ...input,
    ...overrides,
    observations: [
      {
        name: 'widget',
        version: '1.0.0',
        documentId: 'https://example.org/spdx/app-1',
        reference,
      },
    ],
  }).references[0]!;
}

describe('SPDX custom LicenseRef coverage companion', () => {
  it('resolves exact local LicenseRef against matching document and identifier', () => {
    const result = evaluateSpdxCustomReferenceCoverage(baseInput());
    expect(result.validatorVersion).toBe(SPDX_CUSTOM_REFERENCE_COVERAGE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.inventoryComplete).toBe(true);
    expect(result.references).toEqual([
      {
        name: 'widget',
        version: '1.0.0',
        documentId: 'https://example.org/spdx/app-1',
        reference: 'LicenseRef-Proprietary-1',
        occurrenceCount: 1,
        repeated: false,
        status: 'declared',
        matchedRecordCount: 1,
        distinctRecordCount: 1,
        diagnostics: [],
      },
    ]);
    expect(result.summary).toEqual({
      observationCount: 1,
      repeatedObservationCount: 0,
      extractedRecordCount: 1,
      declaredCount: 1,
      missingDeclarationCount: 0,
      conflictingRecordCount: 0,
      incompleteInventoryCount: 0,
      unresolvedExternalDocumentCount: 0,
      unsupportedSyntaxCount: 0,
    });
  });

  it('distinguishes missing declarations from incomplete inventory', () => {
    const missing = evaluateOne('LicenseRef-Missing', {
      extractedLicenses: [],
      inventoryComplete: true,
    });
    expect(missing.status).toBe('missing_declaration');
    expect(missing.matchedRecordCount).toBe(0);
    expect(missing.distinctRecordCount).toBe(0);
    expect(missing.diagnostics).toEqual([{ code: 'missing-extracted-license' }]);

    const incomplete = evaluateOne('LicenseRef-Missing', {
      extractedLicenses: [],
      inventoryComplete: false,
    });
    expect(incomplete.status).toBe('incomplete_inventory');
    expect(incomplete.matchedRecordCount).toBe(0);
    expect(incomplete.distinctRecordCount).toBe(0);
    expect(incomplete.diagnostics).toEqual([{ code: 'incomplete-inventory' }]);
  });

  it('still resolves declared references when inventoryComplete is false', () => {
    const result = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      inventoryComplete: false,
    });
    expect(result.inventoryComplete).toBe(false);
    expect(result.references[0]?.status).toBe('declared');
    expect(result.summary.declaredCount).toBe(1);
    expect(result.summary.incompleteInventoryCount).toBe(0);
  });

  it('distinguishes conflicting records from exact duplicate records', () => {
    const duplicate = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      extractedLicenses: [
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
          name: 'Proprietary Notice 1',
        },
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
          name: 'Proprietary Notice 1',
        },
      ],
    });
    expect(duplicate.references[0]).toMatchObject({
      status: 'declared',
      matchedRecordCount: 2,
      distinctRecordCount: 1,
      diagnostics: [],
    });

    const conflictingDigest = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      extractedLicenses: [
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
          name: 'Proprietary Notice 1',
        },
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:bbbb',
          name: 'Proprietary Notice 1',
        },
      ],
    });
    expect(conflictingDigest.references[0]).toMatchObject({
      status: 'conflicting_records',
      matchedRecordCount: 2,
      distinctRecordCount: 2,
      diagnostics: [
        {
          code: 'conflicting-extracted-licenses',
          recordCount: 2,
          distinctRecordCount: 2,
        },
      ],
    });

    const conflictingName = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      extractedLicenses: [
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
          name: 'Notice A',
        },
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
          name: 'Notice B',
        },
      ],
    });
    expect(conflictingName.references[0]?.status).toBe('conflicting_records');
    expect(conflictingName.references[0]?.distinctRecordCount).toBe(2);
    expect(conflictingName.summary.conflictingRecordCount).toBe(1);
  });

  it('tracks conflicting records even when inventoryComplete is false', () => {
    const result = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      inventoryComplete: false,
      extractedLicenses: [
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:aaaa',
        },
        {
          documentId: 'https://example.org/spdx/app-1',
          licenseId: 'LicenseRef-Proprietary-1',
          extractedTextDigest: 'sha256:bbbb',
        },
      ],
    });
    expect(result.references[0]?.status).toBe('conflicting_records');
    expect(result.summary.conflictingRecordCount).toBe(1);
  });

  it('isolates identical LicenseRef identifiers across separate documents', () => {
    const result = evaluateSpdxCustomReferenceCoverage({
      observations: [
        {
          name: 'pkg-a',
          version: '1.0.0',
          documentId: 'doc-a',
          reference: 'LicenseRef-Internal',
        },
        {
          name: 'pkg-b',
          version: '1.0.0',
          documentId: 'doc-b',
          reference: 'LicenseRef-Internal',
        },
        {
          name: 'pkg-c',
          version: '1.0.0',
          documentId: 'doc-c',
          reference: 'LicenseRef-Internal',
        },
      ],
      extractedLicenses: [
        {
          documentId: 'doc-a',
          licenseId: 'LicenseRef-Internal',
          extractedTextDigest: 'sha256:1111',
        },
        {
          documentId: 'doc-b',
          licenseId: 'LicenseRef-Internal',
          extractedTextDigest: 'sha256:2222',
        },
        {
          documentId: 'doc-b',
          licenseId: 'LicenseRef-Internal',
          extractedTextDigest: 'sha256:3333',
        },
      ],
      inventoryComplete: true,
      provenance: { origin: 'executed', tool: 'spdx-decoder', version: '2.3.0' },
    });

    expect(result.references.map((entry) => [entry.documentId, entry.status])).toEqual([
      ['doc-a', 'declared'],
      ['doc-b', 'conflicting_records'],
      ['doc-c', 'missing_declaration'],
    ]);
    expect(result.summary).toMatchObject({
      observationCount: 3,
      repeatedObservationCount: 0,
      declaredCount: 1,
      conflictingRecordCount: 1,
      missingDeclarationCount: 1,
    });
  });

  it('prevents delimiter collisions between documentId and licenseId', () => {
    const result = evaluateSpdxCustomReferenceCoverage({
      observations: [
        {
          name: 'pkg',
          version: '1.0.0',
          documentId: 'doc:LicenseRef-A',
          reference: 'LicenseRef-B',
        },
      ],
      extractedLicenses: [
        {
          documentId: 'doc',
          licenseId: 'LicenseRef-A-LicenseRef-B',
          extractedTextDigest: 'sha256:1111',
        },
      ],
      inventoryComplete: true,
      provenance: { origin: 'executed', tool: 'spdx-decoder', version: '2.3.0' },
    });
    expect(result.references[0]?.status).toBe('missing_declaration');
  });

  it('preserves repeated references in order and reports occurrence counts', () => {
    const obs: SpdxCustomReferenceObservation = {
      name: 'widget',
      version: '1.0.0',
      documentId: 'doc-a',
      reference: 'LicenseRef-Shared',
    };
    const result = evaluateSpdxCustomReferenceCoverage({
      observations: [obs, { ...obs, version: '2.0.0' }, obs, obs],
      extractedLicenses: [
        {
          documentId: 'doc-a',
          licenseId: 'LicenseRef-Shared',
          extractedTextDigest: 'sha256:aaaa',
        },
      ],
      inventoryComplete: true,
      provenance: { origin: 'executed', tool: 'spdx-decoder', version: '2.3.0' },
    });

    expect(
      result.references.map((entry) => [entry.version, entry.occurrenceCount, entry.repeated]),
    ).toEqual([
      ['1.0.0', 1, false],
      ['2.0.0', 1, false],
      ['1.0.0', 2, true],
      ['1.0.0', 3, true],
    ]);
    expect(result.summary.observationCount).toBe(4);
    expect(result.summary.repeatedObservationCount).toBe(2);
    expect(result.summary.declaredCount).toBe(4);
  });

  it('reports DocumentRef external references as unresolved external document scope', () => {
    const result = evaluateOne('DocumentRef-upstream.spdx:LicenseRef-Vendor-1');
    expect(result.status).toBe('unresolved_external_document');
    expect(result.matchedRecordCount).toBe(0);
    expect(result.distinctRecordCount).toBe(0);
    expect(result.diagnostics).toEqual([{ code: 'unresolved-external-document' }]);
  });

  it.each([
    '',
    'MIT',
    'Apache-2.0',
    'NONE',
    'NOASSERTION',
    'LicenseRef-',
    'licenseref-lower',
    'LicenseRef-Foo+',
    'LicenseRef-Foo AND MIT',
    'LicenseRef-Foo OR LicenseRef-Bar',
    'LicenseRef-Foo WITH Classpath-exception-2.0',
    '(LicenseRef-Foo)',
    'LicenseRef-Foo/bar',
    'LicenseRef-Foo bar',
    ' LicenseRef-Foo',
    'DocumentRef-:LicenseRef-Foo',
    'DocumentRef-ext:LicenseRef-',
    'DocumentRef-ext:MIT',
    'documentref-ext:LicenseRef-Foo',
  ])('classifies unsupported syntax explicitly: %s', (reference) => {
    const result = evaluateOne(reference);
    expect(result.status).toBe('unsupported_syntax');
    expect(result.matchedRecordCount).toBe(0);
    expect(result.distinctRecordCount).toBe(0);
    expect(result.diagnostics).toEqual([{ code: 'unsupported-syntax' }]);
  });

  it('never promotes untrusted provenance or adds approval/text fields', () => {
    for (const [origin, expectedLevel] of [
      ['executed', 'static_tool'],
      ['caller_claimed', 'model_inferred'],
      ['model_inferred', 'model_inferred'],
    ] as const) {
      const result = evaluateSpdxCustomReferenceCoverage({
        ...baseInput(),
        provenance: { origin, tool: 'spdx-decoder', version: '2.3.0' },
      });
      expect(result.evidenceLevel).toBe(expectedLevel);
      expect(result.provenance).toEqual({ origin, tool: 'spdx-decoder', version: '2.3.0' });
      const entry = result.references[0]!;
      expect(entry).not.toHaveProperty('provenance');
      expect(entry).not.toHaveProperty('evidenceLevel');
      expect(entry).not.toHaveProperty('approved');
      expect(entry).not.toHaveProperty('licenseText');
      expect(entry).not.toHaveProperty('extractedText');
      expect(entry).not.toHaveProperty('extractedTextDigest');
    }
  });

  it('does not mutate caller input', () => {
    const input = baseInput();
    const snapshot = structuredClone(input);
    const result = evaluateSpdxCustomReferenceCoverage(input);
    expect(input).toEqual(snapshot);
    expect(result.provenance).not.toBe(input.provenance);
  });

  it('snapshots provenance, observation, and record fields once', () => {
    let originReads = 0;
    let toolReads = 0;
    let versionReads = 0;
    const provenance = {
      get origin(): 'caller_claimed' | 'executed' {
        return ++originReads === 1 ? 'caller_claimed' : 'executed';
      },
      get tool() {
        toolReads++;
        return 'spdx-decoder';
      },
      get version() {
        versionReads++;
        return '2.3.0';
      },
    };

    let obsRefReads = 0;
    const observation = {
      name: 'widget',
      version: '1.0.0',
      documentId: 'doc-a',
      get reference() {
        return ++obsRefReads === 1 ? 'LicenseRef-A' : 'MIT';
      },
    };

    let recDigestReads = 0;
    const record = {
      documentId: 'doc-a',
      licenseId: 'LicenseRef-A',
      get extractedTextDigest() {
        return ++recDigestReads === 1 ? 'sha256:aaaa' : 'sha256:bbbb';
      },
      name: 'Notice',
    };

    const result = evaluateSpdxCustomReferenceCoverage({
      observations: [observation],
      extractedLicenses: [record],
      inventoryComplete: true,
      provenance,
    });

    expect([originReads, toolReads, versionReads, obsRefReads, recDigestReads]).toEqual([
      1, 1, 1, 1, 1,
    ]);
    expect(result.provenance.origin).toBe('caller_claimed');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.references[0]?.reference).toBe('LicenseRef-A');
    expect(result.references[0]?.status).toBe('declared');
  });

  it('enforces deterministic limits and rejects invalid input without coercion', () => {
    const input = baseInput();

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        inventoryComplete: 'true' as unknown as boolean,
      }),
    ).toThrow('invalid input');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        observations: new Array(1),
      }),
    ).toThrow('invalid observation');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        extractedLicenses: new Array(1),
      }),
    ).toThrow('invalid extracted license record');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        extractedLicenses: [
          {
            documentId: 'doc-a',
            licenseId: 'MIT',
            extractedTextDigest: 'sha256:aaaa',
          },
        ],
      }),
    ).toThrow('invalid extracted license record');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        observations: [
          {
            name: 'widget',
            version: '1.0.0',
            documentId: 'doc-a',
            reference: 'x'.repeat(257),
          },
        ],
      }),
    ).toThrow('invalid observation');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        observations: Array.from({ length: 2001 }, () => input.observations[0]!),
      }),
    ).toThrow('invalid input');

    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        extractedLicenses: Array.from({ length: 10001 }, () => input.extractedLicenses[0]!),
      }),
    ).toThrow('invalid input');

    let conversions = 0;
    const proxyObservations = new Proxy(input.observations, {
      get(target, key) {
        if (key === 'length') {
          return {
            valueOf: () => {
              conversions++;
              return 0;
            },
          };
        }
        return Reflect.get(target, key);
      },
    });
    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        observations: proxyObservations,
      }),
    ).toThrow('invalid input');
    expect(conversions).toBe(0);
  });

  it('enforces the total character resource limit across observations and records', () => {
    const input = baseInput();
    const bigDoc = 'd'.repeat(1024);
    const observations = Array.from({ length: 500 }, () => ({
      name: 'a'.repeat(500),
      version: '1.0.0',
      documentId: bigDoc,
      reference: 'LicenseRef-A',
    }));
    const extractedLicenses = Array.from({ length: 500 }, (_, i) => ({
      documentId: bigDoc,
      licenseId: `LicenseRef-A-${i}`,
      extractedTextDigest: 'sha256:aaaa',
    }));
    expect(() =>
      evaluateSpdxCustomReferenceCoverage({
        ...input,
        observations,
        extractedLicenses,
      }),
    ).toThrow('resource limit');
  });

  it('only processes entries within captured array lengths', () => {
    const observations = Array.from({ length: 2000 }, () => ({
      name: 'x',
      version: '1.0.0',
      documentId: 'doc-a',
      reference: 'LicenseRef-A',
    }));
    const firstObs = observations[0]!;
    Object.defineProperty(observations, 0, {
      get() {
        observations.push(firstObs);
        return firstObs;
      },
    });
    const extractedLicenses = [
      {
        documentId: 'doc-a',
        licenseId: 'LicenseRef-A',
        extractedTextDigest: 'sha256:aaaa',
      },
    ];
    const firstRec = extractedLicenses[0]!;
    Object.defineProperty(extractedLicenses, 0, {
      get() {
        extractedLicenses.push({
          ...firstRec,
          extractedTextDigest: 'sha256:bbbb',
        });
        return firstRec;
      },
    });

    const result = evaluateSpdxCustomReferenceCoverage({
      ...baseInput(),
      observations,
      extractedLicenses,
    });
    expect(result.references).toHaveLength(2000);
    expect(result.references[0]?.status).toBe('declared');
    expect(result.summary.extractedRecordCount).toBe(1);
    expect(extractedLicenses).toHaveLength(2);
  });
});
