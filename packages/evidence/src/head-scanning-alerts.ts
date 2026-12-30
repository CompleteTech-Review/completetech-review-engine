import {
  assertProvenance,
  normalizeSarif,
  NormalizationError,
  unsafeCharacters,
  type NormalizedSarif,
  type TrustedToolProvenance,
} from './sarif.js';

/** Supplied by the admission boundary, independently of alert contents. */
export interface AlertScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}
export interface AlertObservation extends AlertScope {
  readonly alertNumber: number;
  readonly toolId: string;
  readonly ruleId: string;
  readonly message: string;
  readonly severity: 'error' | 'warning' | 'note' | 'none';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}
export interface AlertPage extends AlertScope {
  readonly alerts: readonly AlertObservation[];
  readonly next: string | null;
}
export interface AlertSource {
  read(scope: AlertScope, cursor: string | null, signal?: AbortSignal): Promise<AlertPage>;
}
export type AlertIngestionResult =
  | { readonly status: 'permission_unavailable' | 'incomplete' }
  | {
      readonly status: 'complete';
      /** The independently admitted scope used for every page and normalized alert. */
      readonly scope: AlertScope;
      readonly alerts: readonly {
        readonly identity: {
          readonly installationId: number;
          readonly repositoryId: number;
          readonly alertNumber: number;
          readonly toolId: string;
        };
        readonly evidence: NormalizedSarif;
      }[];
    };

const validScope = (s: AlertScope) =>
  s &&
  Number.isSafeInteger(s.installationId) &&
  s.installationId > 0 &&
  Number.isSafeInteger(s.repositoryId) &&
  s.repositoryId > 0 &&
  typeof s.headSha === 'string' &&
  /^[a-f0-9]{40}$/.test(s.headSha);
const sameScope = (a: AlertScope, b: AlertScope) =>
  a.installationId === b.installationId &&
  a.repositoryId === b.repositoryId &&
  a.headSha === b.headSha;

/** The grant and source must be supplied by trusted server boundaries, never alert data. */
export async function ingestHeadScanningAlerts(
  input: {
    readonly scope: AlertScope;
    readonly permission: (AlertScope & { readonly security: 'read' | 'write' | 'none' }) | null;
    readonly source: AlertSource;
    readonly toolProvenance: (toolId: string) => TrustedToolProvenance;
  },
  signal?: AbortSignal,
): Promise<AlertIngestionResult> {
  if (!input || !input.scope) throw new NormalizationError('invalid_provenance');
  const scope = Object.freeze({
    installationId: input.scope.installationId,
    repositoryId: input.scope.repositoryId,
    headSha: input.scope.headSha,
  });
  if (!validScope(scope)) throw new NormalizationError('invalid_provenance');
  const { permission, source, toolProvenance } = input;
  if (
    !permission ||
    !validScope(permission) ||
    !sameScope(scope, permission) ||
    !['read', 'write'].includes(permission.security)
  )
    return { status: 'permission_unavailable' };
  if (!source || typeof source.read !== 'function' || typeof toolProvenance !== 'function')
    throw new NormalizationError('invalid_input');
  const seen = new Map<
    number,
    {
      signature: string;
      item: {
        identity: {
          installationId: number;
          repositoryId: number;
          alertNumber: number;
          toolId: string;
        };
        evidence: NormalizedSarif;
      };
    }
  >();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let count = 0;
  let bytes = 0;
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await source.read(scope, cursor, signal);
    if (!page || !validScope(page) || !sameScope(scope, page))
      throw new NormalizationError('invalid_provenance');
    if (
      !Array.isArray(page.alerts) ||
      (page.next !== null &&
        (typeof page.next !== 'string' ||
          !page.next ||
          page.next.length > 1024 ||
          unsafeCharacters(page.next)))
    )
      throw new NormalizationError('invalid_input');
    count += page.alerts.length;
    if (count > 2000) throw new NormalizationError('size_limit');
    try {
      bytes += Buffer.byteLength(JSON.stringify(page.alerts));
    } catch {
      throw new NormalizationError('invalid_input');
    }
    if (bytes > 2 * 1024 * 1024) throw new NormalizationError('size_limit');
    for (const alert of page.alerts) {
      if (
        !alert ||
        !validScope(alert) ||
        alert.installationId !== scope.installationId ||
        alert.repositoryId !== scope.repositoryId
      )
        throw new NormalizationError('invalid_provenance');
      if (alert.headSha !== scope.headSha) continue;
      if (
        !Number.isSafeInteger(alert.alertNumber) ||
        alert.alertNumber < 1 ||
        typeof alert.toolId !== 'string' ||
        !alert.toolId.trim() ||
        alert.toolId.length > 128 ||
        unsafeCharacters(alert.toolId) ||
        typeof alert.path !== 'string'
      )
        throw new NormalizationError('invalid_input');
      const provenance = toolProvenance(alert.toolId);
      assertProvenance(provenance);
      let uri: string;
      try {
        uri = encodeURI(alert.path).replace(/%25/g, '%2525');
      } catch {
        throw new NormalizationError('invalid_sarif');
      }
      const document = {
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: provenance.toolName, version: provenance.toolVersion } },
            results: [
              {
                ruleId: alert.ruleId,
                level: alert.severity,
                message: { text: alert.message },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri },
                      region: { startLine: alert.startLine, endLine: alert.endLine },
                    },
                  },
                ],
              },
            ],
          },
        ],
      };
      const evidence = normalizeSarif(Buffer.from(JSON.stringify(document)), provenance);
      const identity = Object.freeze({
        installationId: scope.installationId,
        repositoryId: scope.repositoryId,
        alertNumber: alert.alertNumber,
        toolId: alert.toolId,
      });
      const signature = JSON.stringify([identity, evidence]);
      const previous = seen.get(alert.alertNumber);
      if (previous && previous.signature !== signature)
        throw new NormalizationError('invalid_provenance');
      if (!previous)
        seen.set(alert.alertNumber, { signature, item: Object.freeze({ identity, evidence }) });
    }
    if (page.next === null)
      return {
        status: 'complete',
        scope,
        alerts: Object.freeze([...seen.values()].map((entry) => entry.item)),
      };
    if (cursors.has(page.next)) return { status: 'incomplete' };
    cursors.add(page.next);
    cursor = page.next;
  }
  return { status: 'incomplete' };
}
