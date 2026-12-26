import type { ReactElement } from 'react';

/** A grant already scoped to the tenant by the caller. This view does not authorize work. */
export interface DisplayGrant {
  readonly key: string;
  readonly value: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

/** Passive projection at an explicit instant; invalid dates and values are omitted. */
export function noPaymentGrants(
  grants: readonly DisplayGrant[],
  asOf: Date,
): readonly DisplayGrant[] {
  const at = asOf.getTime();
  if (!Number.isFinite(at)) return [];
  return grants.filter((grant) => {
    const from = Date.parse(grant.effectiveFrom);
    const to = grant.effectiveTo === null ? Infinity : Date.parse(grant.effectiveTo);
    return (
      grant.key.length > 0 &&
      Number.isFinite(grant.value) &&
      grant.value >= 0 &&
      Number.isFinite(from) &&
      !Number.isNaN(to) &&
      from <= at &&
      at < to
    );
  });
}

/** Display only: the review runtime does not yet enforce these grants. */
export function NoPaymentGrants({
  grants,
  asOf,
}: {
  readonly grants: readonly DisplayGrant[];
  readonly asOf: Date;
}): ReactElement {
  const active = noPaymentGrants(grants, asOf);
  return (
    <section aria-label="Developer grants">
      <h2>Developer grants</h2>
      <p>These values are informational; review admission does not yet enforce them.</p>
      {active.length === 0 ? (
        <p>No active grants to display.</p>
      ) : (
        <dl>
          {active.map((grant, index) => (
            <div key={`${grant.key}-${index}`}>
              <dt>{grant.key}</dt>
              <dd>{grant.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
