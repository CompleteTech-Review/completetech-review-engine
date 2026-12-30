import { createHash } from 'node:crypto';

/** Offline comparison of normalized FormatJS catalogs and recorded source revisions. */

export const FORMATJS_TRANSLATION_KEY_DRIFT_VERSION = '1.0.0';

export const FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS = {
  maxCatalogs: 256,
  maxMessagesPerCatalog: 5000,
  maxMessageIdLength: 1024,
  maxLocaleLength: 128,
  maxFilePathLength: 1024,
  maxMessageLength: 100_000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface FormatJsTranslationLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface FormatJsDefaultMessage {
  readonly id: string;
  readonly defaultMessage: string;
  readonly location: FormatJsTranslationLocation;
}

export interface FormatJsSourceCatalog {
  readonly locale: string;
  readonly messages: readonly FormatJsDefaultMessage[];
}

export interface FormatJsTranslation {
  readonly id: string;
  readonly message: string;
  /** SHA-256 of the exact default message used when this translation was recorded. */
  readonly sourceDigest?: string;
  readonly sourceDigestStatus?: 'complete' | 'incomplete';
  readonly location: FormatJsTranslationLocation;
}

export interface FormatJsTranslationCatalog {
  readonly locale: string;
  readonly messages: readonly FormatJsTranslation[];
}

export interface FormatJsTranslationKeyDriftInput {
  readonly source: FormatJsSourceCatalog;
  readonly translations: readonly FormatJsTranslationCatalog[];
}

export type FormatJsTranslationKeyDriftCode =
  | 'stale-translation'
  | 'missing-source-digest'
  | 'incomplete-source-digest'
  | 'ambiguous-message-id';

export interface FormatJsTranslationKeyDriftDiagnostic {
  readonly code: FormatJsTranslationKeyDriftCode;
  readonly locale: string;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsTranslationLocation;
  readonly targetLocation?: FormatJsTranslationLocation;
  readonly expectedSourceDigest?: string;
  readonly recordedSourceDigest?: string;
}

export interface FormatJsTranslationKeyDriftResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly FormatJsTranslationKeyDriftDiagnostic[];
}

type RecordValue = Record<string, unknown>;

function isPlainObject(value: unknown): value is RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function read(value: RecordValue, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function readOptional(value: RecordValue, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !('value' in descriptor)) throw new Error('invalid input');
  return descriptor?.value;
}

function assertRecord(value: unknown): asserts value is RecordValue {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error('invalid input');
  }
}

function denseArray(value: unknown, max: number): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
  }
  return value;
}

function boundedString(value: unknown, max: number, empty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!empty && !value.trim()) throw new Error('invalid input');
  return value;
}

function location(value: unknown): FormatJsTranslationLocation {
  assertRecord(value);
  const file = boundedString(
    read(value, 'file'),
    FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxFilePathLength,
  );
  const line = read(value, 'line');
  const columnDescriptor = Object.getOwnPropertyDescriptor(value, 'column');
  if (columnDescriptor && !('value' in columnDescriptor)) throw new Error('invalid input');
  const column = columnDescriptor?.value;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
    throw new Error('invalid input');
  if (
    column !== undefined &&
    (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1)
  ) {
    throw new Error('invalid input');
  }
  return { file, line, ...(column !== undefined ? { column } : {}) };
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface IndexedMessage {
  readonly id: string;
  readonly location: FormatJsTranslationLocation;
  readonly defaultMessage?: string;
  readonly sourceDigest?: string;
  readonly sourceDigestStatus?: 'complete' | 'incomplete';
}

function indexMessages(
  raw: unknown,
  source: boolean,
  countCharacters: (value: string) => void,
): { readonly unique: Map<string, IndexedMessage>; readonly ambiguous: Set<string> } {
  const items = denseArray(raw, FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxMessagesPerCatalog);
  const unique = new Map<string, IndexedMessage>();
  const ambiguous = new Set<string>();
  for (const rawMessage of items) {
    assertRecord(rawMessage);
    const id = boundedString(
      read(rawMessage, 'id'),
      FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxMessageIdLength,
      true,
    );
    countCharacters(id);
    const messageLocation = location(read(rawMessage, 'location'));
    countCharacters(messageLocation.file);
    let message: string | undefined;
    let sourceDigest: string | undefined;
    let sourceDigestStatus: 'complete' | 'incomplete' | undefined;
    if (source) {
      message = boundedString(
        read(rawMessage, 'defaultMessage'),
        FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxMessageLength,
        true,
      );
      countCharacters(message);
    } else {
      message = boundedString(
        read(rawMessage, 'message'),
        FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxMessageLength,
        true,
      );
      countCharacters(message);
      const rawDigest = readOptional(rawMessage, 'sourceDigest');
      if (rawDigest !== undefined) {
        sourceDigest = boundedString(rawDigest, 64);
        if (!/^[a-f0-9]{64}$/.test(sourceDigest)) throw new Error('invalid input');
      }
      const status = readOptional(rawMessage, 'sourceDigestStatus');
      if (status !== undefined && status !== 'complete' && status !== 'incomplete')
        throw new Error('invalid input');
      sourceDigestStatus = status as 'complete' | 'incomplete' | undefined;
    }
    const normalized: IndexedMessage = {
      id,
      location: messageLocation,
      ...(source
        ? { defaultMessage: message }
        : {
            ...(sourceDigest !== undefined ? { sourceDigest } : {}),
            ...(sourceDigestStatus !== undefined ? { sourceDigestStatus } : {}),
          }),
    };
    if (unique.has(id)) {
      unique.delete(id);
      ambiguous.add(id);
    } else if (!ambiguous.has(id)) {
      unique.set(id, normalized);
    }
  }
  return { unique, ambiguous };
}

export function compareFormatJsTranslationKeyDrift(
  input: FormatJsTranslationKeyDriftInput,
): FormatJsTranslationKeyDriftResult {
  assertRecord(input);
  const sourceRaw = read(input, 'source');
  const translationsRaw = denseArray(
    read(input, 'translations'),
    FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxCatalogs,
  );
  assertRecord(sourceRaw);
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const sourceLocale = boundedString(
    read(sourceRaw, 'locale'),
    FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxLocaleLength,
  );
  countCharacters(sourceLocale);
  const source = indexMessages(read(sourceRaw, 'messages'), true, countCharacters);
  const locales = new Set<string>();
  const catalogs = translationsRaw.map((rawCatalog) => {
    assertRecord(rawCatalog);
    const locale = boundedString(
      read(rawCatalog, 'locale'),
      FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxLocaleLength,
    );
    countCharacters(locale);
    if (locales.has(locale)) throw new Error('duplicate locale');
    locales.add(locale);
    return { locale, ...indexMessages(read(rawCatalog, 'messages'), false, countCharacters) };
  });

  const diagnostics: FormatJsTranslationKeyDriftDiagnostic[] = [];
  const append = (diagnostic: FormatJsTranslationKeyDriftDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_TRANSLATION_KEY_DRIFT_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const catalog of catalogs) {
    const ids = new Set([...catalog.unique.keys(), ...catalog.ambiguous]);
    for (const id of [...ids].sort()) {
      const target = catalog.unique.get(id);
      if (source.ambiguous.has(id) || catalog.ambiguous.has(id)) {
        append({
          code: 'ambiguous-message-id',
          locale: catalog.locale,
          messageId: id,
          ...(target ? { targetLocation: target.location } : {}),
        });
        continue;
      }
      if (!target) continue;
      const sourceMessage = source.unique.get(id);
      if (!sourceMessage) continue;
      const base = {
        locale: catalog.locale,
        messageId: id,
        sourceLocation: sourceMessage.location,
        targetLocation: target.location,
      };
      if (target.sourceDigestStatus === 'incomplete') {
        append({
          code: 'incomplete-source-digest',
          ...base,
          ...(target.sourceDigest ? { recordedSourceDigest: target.sourceDigest } : {}),
        });
      } else if (!target.sourceDigest) {
        append({ code: 'missing-source-digest', ...base });
      } else {
        const expectedSourceDigest = sha256(sourceMessage.defaultMessage!);
        if (target.sourceDigest !== expectedSourceDigest) {
          append({
            code: 'stale-translation',
            ...base,
            expectedSourceDigest,
            recordedSourceDigest: target.sourceDigest,
          });
        }
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.locale, b.locale) ||
      compareStrings(a.messageId, b.messageId) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: FORMATJS_TRANSLATION_KEY_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
