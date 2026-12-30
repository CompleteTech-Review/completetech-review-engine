/** Offline companion for explicit local SPDX LicenseRef observations. */

export const SPDX_CUSTOM_REFERENCE_COVERAGE_VERSION = '1.0.0' as const;

const MAX_OBSERVATIONS = 2_000;
const MAX_EXTRACTED_RECORDS = 10_000;
const MAX_TEXT_LENGTH = 1_024;
const MAX_REFERENCE_LENGTH = 256;
const MAX_DIGEST_LENGTH = 128;
const MAX_RECORD_NAME_LENGTH = 256;
const MAX_PROVENANCE_LENGTH = 256;
const MAX_TOTAL_CHARACTERS = 1_000_000;

const localLicenseRefPattern = /^LicenseRef-[A-Za-z0-9.-]+$/;
const externalLicenseRefPattern = /^DocumentRef-[A-Za-z0-9.-]+:LicenseRef-[A-Za-z0-9.-]+$/;

export type SpdxCustomReferenceOrigin = 'executed' | 'caller_claimed' | 'model_inferred';

export interface SpdxCustomReferenceProvenance {
  readonly origin: SpdxCustomReferenceOrigin;
  readonly tool: string;
  readonly version: string;
}

export interface SpdxCustomReferenceObservation {
  readonly name: string;
  readonly version: string;
  readonly documentId: string;
  readonly reference: string;
}

export interface SpdxExtractedLicenseRecord {
  readonly documentId: string;
  readonly licenseId: string;
  readonly extractedTextDigest: string;
  readonly name?: string;
}

export interface SpdxCustomReferenceCoverageInput {
  readonly observations: readonly SpdxCustomReferenceObservation[];
  readonly extractedLicenses: readonly SpdxExtractedLicenseRecord[];
  readonly inventoryComplete: boolean;
  readonly provenance: SpdxCustomReferenceProvenance;
}

export type SpdxCustomReferenceStatus =
  | 'declared'
  | 'missing_declaration'
  | 'conflicting_records'
  | 'incomplete_inventory'
  | 'unresolved_external_document'
  | 'unsupported_syntax';

export type SpdxCustomReferenceDiagnostic =
  | { readonly code: 'missing-extracted-license' }
  | {
      readonly code: 'conflicting-extracted-licenses';
      readonly recordCount: number;
      readonly distinctRecordCount: number;
    }
  | { readonly code: 'incomplete-inventory' }
  | { readonly code: 'unresolved-external-document' }
  | { readonly code: 'unsupported-syntax' };

export interface SpdxCustomReferenceEntry {
  readonly name: string;
  readonly version: string;
  readonly documentId: string;
  readonly reference: string;
  readonly occurrenceCount: number;
  readonly repeated: boolean;
  readonly status: SpdxCustomReferenceStatus;
  readonly matchedRecordCount: number;
  readonly distinctRecordCount: number;
  readonly diagnostics: readonly SpdxCustomReferenceDiagnostic[];
}

export interface SpdxCustomReferenceCoverageSummary {
  readonly observationCount: number;
  readonly repeatedObservationCount: number;
  readonly extractedRecordCount: number;
  readonly declaredCount: number;
  readonly missingDeclarationCount: number;
  readonly conflictingRecordCount: number;
  readonly incompleteInventoryCount: number;
  readonly unresolvedExternalDocumentCount: number;
  readonly unsupportedSyntaxCount: number;
}

export interface SpdxCustomReferenceCoverageResult {
  readonly validatorVersion: typeof SPDX_CUSTOM_REFERENCE_COVERAGE_VERSION;
  readonly provenance: SpdxCustomReferenceProvenance;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly references: readonly SpdxCustomReferenceEntry[];
  readonly summary: SpdxCustomReferenceCoverageSummary;
}

interface ExtractedBucket {
  matchedRecordCount: number;
  readonly distinctKeys: Set<string>;
}

function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function readLength(value: unknown, max: number): number {
  if (!Array.isArray(value)) throw new Error('invalid input');
  const count = value.length;
  if (!Number.isSafeInteger(count) || count < 0 || count > max) throw new Error('invalid input');
  return count;
}

function documentLicenseKey(documentId: string, licenseId: string): string {
  return `${documentId.length}:${documentId}${licenseId}`;
}

function observationKey(
  name: string,
  version: string,
  documentId: string,
  reference: string,
): string {
  return `${name.length}:${name}${version.length}:${version}${documentId.length}:${documentId}${reference}`;
}

function recordIdentityKey(digest: string, name: string | undefined): string {
  return name === undefined
    ? `${digest.length}:${digest}:`
    : `${digest.length}:${digest}:${name.length}:${name}`;
}

export function evaluateSpdxCustomReferenceCoverage(
  input: SpdxCustomReferenceCoverageInput,
): SpdxCustomReferenceCoverageResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');

  const provenanceInput = input.provenance;
  const observationsInput = input.observations;
  const extractedInput = input.extractedLicenses;
  const inventoryComplete = input.inventoryComplete;

  if (
    !provenanceInput ||
    typeof provenanceInput !== 'object' ||
    typeof inventoryComplete !== 'boolean'
  ) {
    throw new Error('invalid input');
  }

  const origin = provenanceInput.origin;
  const tool = provenanceInput.tool;
  const toolVersion = provenanceInput.version;
  if (
    (origin !== 'executed' && origin !== 'caller_claimed' && origin !== 'model_inferred') ||
    !validText(tool, MAX_PROVENANCE_LENGTH) ||
    !validText(toolVersion, MAX_PROVENANCE_LENGTH)
  ) {
    throw new Error('invalid input');
  }
  const provenance: SpdxCustomReferenceProvenance = {
    origin,
    tool,
    version: toolVersion,
  };

  const observationCount = readLength(observationsInput, MAX_OBSERVATIONS);
  const extractedRecordCount = readLength(extractedInput, MAX_EXTRACTED_RECORDS);

  let totalCharacters = 0;
  function accountCharacters(count: number): void {
    totalCharacters += count;
    if (totalCharacters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }

  const extractedByDocAndId = new Map<string, ExtractedBucket>();
  for (let i = 0; i < extractedRecordCount; i++) {
    if (!Object.hasOwn(extractedInput, i)) throw new Error('invalid extracted license record');
    const record = extractedInput[i];
    if (!record || typeof record !== 'object') throw new Error('invalid extracted license record');

    const documentId = record.documentId;
    const licenseId = record.licenseId;
    const extractedTextDigest = record.extractedTextDigest;
    const recordName = record.name;

    if (
      !validText(documentId, MAX_TEXT_LENGTH) ||
      !validText(licenseId, MAX_REFERENCE_LENGTH) ||
      !localLicenseRefPattern.test(licenseId) ||
      !validText(extractedTextDigest, MAX_DIGEST_LENGTH) ||
      (recordName !== undefined && !validText(recordName, MAX_RECORD_NAME_LENGTH))
    ) {
      throw new Error('invalid extracted license record');
    }

    accountCharacters(
      documentId.length +
        licenseId.length +
        extractedTextDigest.length +
        (recordName ? recordName.length : 0),
    );

    const key = documentLicenseKey(documentId, licenseId);
    const identity = recordIdentityKey(extractedTextDigest, recordName);
    let bucket = extractedByDocAndId.get(key);
    if (!bucket) {
      bucket = { matchedRecordCount: 0, distinctKeys: new Set() };
      extractedByDocAndId.set(key, bucket);
    }
    bucket.matchedRecordCount += 1;
    bucket.distinctKeys.add(identity);
  }

  const occurrences = new Map<string, number>();
  const references: SpdxCustomReferenceEntry[] = [];
  let repeatedObservationCount = 0;
  let declaredCount = 0;
  let missingDeclarationCount = 0;
  let conflictingRecordCount = 0;
  let incompleteInventoryCount = 0;
  let unresolvedExternalDocumentCount = 0;
  let unsupportedSyntaxCount = 0;

  for (let i = 0; i < observationCount; i++) {
    if (!Object.hasOwn(observationsInput, i)) throw new Error('invalid observation');
    const observation = observationsInput[i];
    if (!observation || typeof observation !== 'object') throw new Error('invalid observation');

    const name = observation.name;
    const version = observation.version;
    const documentId = observation.documentId;
    const reference = observation.reference;

    if (
      !validText(name, MAX_TEXT_LENGTH) ||
      !validText(version, MAX_TEXT_LENGTH) ||
      !validText(documentId, MAX_TEXT_LENGTH) ||
      typeof reference !== 'string' ||
      reference.length > MAX_REFERENCE_LENGTH
    ) {
      throw new Error('invalid observation');
    }

    accountCharacters(name.length + version.length + documentId.length + reference.length);

    const obsKey = observationKey(name, version, documentId, reference);
    const occurrenceCount = (occurrences.get(obsKey) ?? 0) + 1;
    occurrences.set(obsKey, occurrenceCount);
    const repeated = occurrenceCount > 1;
    if (repeated) repeatedObservationCount += 1;

    let status: SpdxCustomReferenceStatus;
    let matchedRecordCount = 0;
    let distinctRecordCount = 0;
    let diagnostics: SpdxCustomReferenceDiagnostic[];

    if (localLicenseRefPattern.test(reference)) {
      const bucket = extractedByDocAndId.get(documentLicenseKey(documentId, reference));
      if (!bucket) {
        if (inventoryComplete) {
          status = 'missing_declaration';
          missingDeclarationCount += 1;
          diagnostics = [{ code: 'missing-extracted-license' }];
        } else {
          status = 'incomplete_inventory';
          incompleteInventoryCount += 1;
          diagnostics = [{ code: 'incomplete-inventory' }];
        }
      } else {
        matchedRecordCount = bucket.matchedRecordCount;
        distinctRecordCount = bucket.distinctKeys.size;
        if (distinctRecordCount > 1) {
          status = 'conflicting_records';
          conflictingRecordCount += 1;
          diagnostics = [
            {
              code: 'conflicting-extracted-licenses',
              recordCount: matchedRecordCount,
              distinctRecordCount,
            },
          ];
        } else {
          status = 'declared';
          declaredCount += 1;
          diagnostics = [];
        }
      }
    } else if (externalLicenseRefPattern.test(reference)) {
      status = 'unresolved_external_document';
      unresolvedExternalDocumentCount += 1;
      diagnostics = [{ code: 'unresolved-external-document' }];
    } else {
      status = 'unsupported_syntax';
      unsupportedSyntaxCount += 1;
      diagnostics = [{ code: 'unsupported-syntax' }];
    }

    references.push({
      name,
      version,
      documentId,
      reference,
      occurrenceCount,
      repeated,
      status,
      matchedRecordCount,
      distinctRecordCount,
      diagnostics,
    });
  }

  return {
    validatorVersion: SPDX_CUSTOM_REFERENCE_COVERAGE_VERSION,
    provenance,
    evidenceLevel: origin === 'executed' ? 'static_tool' : 'model_inferred',
    inventoryComplete,
    references,
    summary: {
      observationCount,
      repeatedObservationCount,
      extractedRecordCount,
      declaredCount,
      missingDeclarationCount,
      conflictingRecordCount,
      incompleteInventoryCount,
      unresolvedExternalDocumentCount,
      unsupportedSyntaxCount,
    },
  };
}
