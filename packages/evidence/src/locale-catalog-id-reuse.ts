/** Detect conflicting normalized FormatJS IDs within explicit catalog scopes. */

export const LOCALE_CATALOG_ID_REUSE_VERSION = '1.0.0';

export const LOCALE_CATALOG_ID_REUSE_LIMITS = {
  maxExtractionUnits: 256,
  maxMessagesPerUnit: 5000,
  maxItems: 20_000,
  maxScopeLength: 1024,
  maxMessageIdLength: 1024,
  maxFilePathLength: 1024,
  maxMessageLength: 100_000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface LocaleCatalogIdReuseLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface LocaleCatalogIdReuseMessage {
  readonly id: string;
  readonly defaultMessage: string;
  readonly location: LocaleCatalogIdReuseLocation;
}

/** One normalized extraction unit belonging to an explicitly identified catalog. */
export interface LocaleCatalogIdReuseExtractionUnit {
  readonly catalogScope: string;
  readonly extractionComplete: boolean;
  readonly messages: readonly LocaleCatalogIdReuseMessage[];
}

export interface LocaleCatalogIdReuseInput {
  readonly extractionUnits: readonly LocaleCatalogIdReuseExtractionUnit[];
}

export type LocaleCatalogIdReuseCode = 'conflicting-default-message' | 'incomplete-extraction';

export interface LocaleCatalogIdReuseDiagnostic {
  readonly code: LocaleCatalogIdReuseCode;
  readonly catalogScope: string;
  readonly messageId?: string;
  readonly locations?: readonly LocaleCatalogIdReuseLocation[];
}

export interface LocaleCatalogIdReuseResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly LocaleCatalogIdReuseDiagnostic[];
}

type RecordValue = Record<string, unknown>;

function isPlainObject(value: unknown): value is RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertRecord(value: unknown): asserts value is RecordValue {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error('invalid input');
  }
}

function read(value: RecordValue, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function boundedString(value: unknown, max: number, empty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!empty && !value.trim()) throw new Error('invalid input');
  return value;
}

function denseArray(value: unknown, max: number): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
  }
  return value;
}

function readLocation(value: unknown): LocaleCatalogIdReuseLocation {
  assertRecord(value);
  const file = boundedString(read(value, 'file'), LOCALE_CATALOG_ID_REUSE_LIMITS.maxFilePathLength);
  const line = read(value, 'line');
  const columnDescriptor = Object.getOwnPropertyDescriptor(value, 'column');
  if (columnDescriptor && !('value' in columnDescriptor)) throw new Error('invalid input');
  const column = columnDescriptor?.value;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
    throw new Error('invalid input');
  }
  if (
    column !== undefined &&
    (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1)
  ) {
    throw new Error('invalid input');
  }
  return { file, line, ...(column !== undefined ? { column } : {}) };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareLocations(
  left: LocaleCatalogIdReuseLocation,
  right: LocaleCatalogIdReuseLocation,
): number {
  return (
    compareStrings(left.file, right.file) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

function locationKey(location: LocaleCatalogIdReuseLocation): string {
  return JSON.stringify([location.file, location.line, location.column ?? null]);
}

export function detectLocaleCatalogIdReuse(
  input: LocaleCatalogIdReuseInput,
): LocaleCatalogIdReuseResult {
  assertRecord(input);
  const units = denseArray(
    read(input, 'extractionUnits'),
    LOCALE_CATALOG_ID_REUSE_LIMITS.maxExtractionUnits,
  );
  let totalItems = 0;
  let totalCharacters = 0;
  const scopes = new Map<
    string,
    {
      complete: boolean;
      definitions: Map<string, Map<string, Map<string, LocaleCatalogIdReuseLocation>>>;
    }
  >();
  const countCharacters = (value: string): void => {
    totalCharacters += value.length;
    if (totalCharacters > LOCALE_CATALOG_ID_REUSE_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };

  for (const rawUnit of units) {
    assertRecord(rawUnit);
    const catalogScope = boundedString(
      read(rawUnit, 'catalogScope'),
      LOCALE_CATALOG_ID_REUSE_LIMITS.maxScopeLength,
    );
    countCharacters(catalogScope);
    const extractionComplete = read(rawUnit, 'extractionComplete');
    if (typeof extractionComplete !== 'boolean') throw new Error('invalid input');
    const messages = denseArray(
      read(rawUnit, 'messages'),
      LOCALE_CATALOG_ID_REUSE_LIMITS.maxMessagesPerUnit,
    );
    totalItems += messages.length;
    if (totalItems > LOCALE_CATALOG_ID_REUSE_LIMITS.maxItems) throw new Error('resource limit');
    const scope = scopes.get(catalogScope) ?? { complete: true, definitions: new Map() };
    scope.complete &&= extractionComplete;
    scopes.set(catalogScope, scope);

    for (const rawMessage of messages) {
      assertRecord(rawMessage);
      const id = boundedString(
        read(rawMessage, 'id'),
        LOCALE_CATALOG_ID_REUSE_LIMITS.maxMessageIdLength,
        true,
      );
      const defaultMessage = boundedString(
        read(rawMessage, 'defaultMessage'),
        LOCALE_CATALOG_ID_REUSE_LIMITS.maxMessageLength,
        true,
      );
      const location = readLocation(read(rawMessage, 'location'));
      countCharacters(id);
      countCharacters(defaultMessage);
      countCharacters(location.file);
      const byDefinition = scope.definitions.get(id) ?? new Map();
      const key = JSON.stringify(defaultMessage);
      const locations = byDefinition.get(key) ?? new Map<string, LocaleCatalogIdReuseLocation>();
      locations.set(locationKey(location), location);
      byDefinition.set(key, locations);
      scope.definitions.set(id, byDefinition);
    }
  }

  const diagnostics: LocaleCatalogIdReuseDiagnostic[] = [];
  const append = (diagnostic: LocaleCatalogIdReuseDiagnostic): void => {
    if (diagnostics.length >= LOCALE_CATALOG_ID_REUSE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };
  for (const [catalogScope, scope] of scopes) {
    if (!scope.complete) append({ code: 'incomplete-extraction', catalogScope });
    for (const [messageId, definitions] of scope.definitions) {
      if (definitions.size < 2) continue;
      const distinctLocations = new Map<string, LocaleCatalogIdReuseLocation>();
      for (const locations of definitions.values()) {
        for (const [key, location] of locations) distinctLocations.set(key, location);
      }
      append({
        code: 'conflicting-default-message',
        catalogScope,
        messageId,
        locations: [...distinctLocations.values()].sort(compareLocations),
      });
    }
  }
  diagnostics.sort(
    (left, right) =>
      compareStrings(left.catalogScope, right.catalogScope) ||
      compareStrings(left.messageId ?? '', right.messageId ?? '') ||
      compareStrings(left.code, right.code),
  );
  return {
    validatorVersion: LOCALE_CATALOG_ID_REUSE_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
