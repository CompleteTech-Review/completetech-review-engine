import { projectHelmRenderInventory } from './helm-render-inventory.js';
import type { ManifestReportEntry, ManifestResource } from './manifest-validation-evidence.js';

type Validation = {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly report: readonly ManifestReportEntry[];
};
type StorageResource = ManifestResource & {
  readonly spec?: {
    readonly resources?: {
      readonly requests?: { readonly storage?: unknown };
    };
  };
};
type Render = {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly StorageResource[];
  }[];
  readonly validation: Validation;
};
type Source = { readonly templatePath: string; readonly documentIndex: number };
type Claim = StorageResource & { readonly source: Source };

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const id = (claim: Pick<StorageResource, 'namespace' | 'name'>) =>
  JSON.stringify([claim.namespace ?? null, claim.name]);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareClaim = (a: Claim, b: Claim) =>
  compareText(a.namespace ?? '', b.namespace ?? '') || compareText(a.name, b.name);

/** Parses the documented quantity subset into an exact rational number of bytes. */
function quantity(value: unknown): { numerator: bigint; denominator: bigint } | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return;
  const match = /^(\d+(?:\.\d+)?)(Ei|Pi|Ti|Gi|Mi|Ki|E|P|T|G|M|k|K|m)?$/.exec(value);
  if (!match) return;
  const decimal = match[1]!;
  const suffix = match[2] ?? '';
  const [whole, fraction = ''] = decimal.split('.');
  const denominator = 10n ** BigInt(fraction.length);
  let numerator = BigInt(`${whole}${fraction}`);
  let multiplier = 1n;
  if (suffix.endsWith('i')) {
    const exponent = ['Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'].indexOf(suffix) + 1;
    multiplier = 1024n ** BigInt(exponent);
  } else if (suffix === 'm') {
    // Kubernetes milli quantity, represented as an exact fraction of a byte.
    numerator *= 1n;
    return { numerator, denominator: denominator * 1000n };
  } else if (suffix) {
    const exponent = ({ k: 1, K: 1, M: 2, G: 3, T: 4, P: 5, E: 6 } as const)[suffix as 'k'];
    multiplier = 1000n ** BigInt(exponent);
  }
  return { numerator: numerator * multiplier, denominator };
}

function collect(render: Render): Claim[] {
  const projection = projectHelmRenderInventory({
    chart: render.chart,
    renderRevision: render.renderRevision,
    completeness: render.completeness,
    templates: render.templates,
    validation: render.validation,
  });
  const sourceByDocument = new Map<string, Source>();
  for (const template of render.templates) {
    for (const resource of template.documents) {
      sourceByDocument.set(JSON.stringify([template.path, resource.documentIndex]), {
        templatePath: template.path,
        documentIndex: resource.documentIndex,
      });
    }
  }
  const claims = projection.resources
    .filter((resource) => resource.apiVersion === 'v1' && resource.kind === 'PersistentVolumeClaim')
    .map((resource) => {
      const original = render.templates
        .find((template) => template.path === resource.source.templatePath)
        ?.documents.find((document) => document.documentIndex === resource.source.documentIndex);
      if (!original) throw new Error('invalid normalized input');
      return {
        ...original,
        source: sourceByDocument.get(
          JSON.stringify([resource.source.templatePath, resource.source.documentIndex]),
        )!,
      };
    });
  if (claims.length > LIMIT) throw new Error('invalid normalized input');
  const identities = new Set<string>();
  for (const claim of claims) {
    const key = id(claim);
    if (identities.has(key)) throw new Error('invalid normalized input');
    identities.add(key);
  }
  return claims;
}

/** Compares standalone PVC storage requests from two validated, complete offline Helm projections. */
export function compareHelmPvcRequestShrink(input: {
  readonly before: Render;
  readonly after: Render;
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    input.before.chart?.name !== input.after.chart?.name ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after)
  )
    throw new Error('invalid normalized input');
  const before = collect(input.before);
  const after = collect(input.after);
  const empty = { reductions: [], inconclusive: [] };
  if (input.renderContext.before !== input.renderContext.after)
    return {
      ...empty,
      diagnostics: [
        { code: 'incomparable-render-context' as const, evidenceLevel: 'static_tool' as const },
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return {
      ...empty,
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      evidenceCeiling: 'static_tool' as const,
    };

  const afterById = new Map(after.map((claim) => [id(claim), claim]));
  const reductions = [];
  const inconclusive = [];
  for (const prior of before.sort(compareClaim)) {
    const next = afterById.get(id(prior));
    if (!next) continue;
    const beforeValue = prior.spec?.resources?.requests?.storage;
    const afterValue = next.spec?.resources?.requests?.storage;
    if (beforeValue === undefined || afterValue === undefined) {
      inconclusive.push({
        code: 'storage-request-inconclusive' as const,
        reason: 'storage-request-omitted' as const,
        ...(prior.namespace === undefined ? {} : { namespace: prior.namespace }),
        claimName: prior.name,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    const a = quantity(beforeValue);
    const b = quantity(afterValue);
    if (!a || !b) {
      inconclusive.push({
        code: 'storage-request-inconclusive' as const,
        reason: 'storage-quantity-unsupported' as const,
        ...(prior.namespace === undefined ? {} : { namespace: prior.namespace }),
        claimName: prior.name,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (b.numerator * a.denominator < a.numerator * b.denominator)
      reductions.push({
        code: 'storage-request-reduced' as const,
        ...(prior.namespace === undefined ? {} : { namespace: prior.namespace }),
        claimName: prior.name,
        beforeRequest: beforeValue as string,
        afterRequest: afterValue as string,
        beforeSource: prior.source,
        afterSource: next.source,
        evidenceLevel: 'static_tool' as const,
      });
  }
  return { reductions, inconclusive, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
