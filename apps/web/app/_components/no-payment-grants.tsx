import type { ReactElement } from 'react';

/** A grant already scoped to the tenant by the caller. This view does not authorize work. */
export interface DisplayGrant {
  readonly key: string;
  readonly value: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

// Require an unambiguous ISO timestamp and validate the calendar before Date.parse,
// which otherwise normalizes dates such as February 30.
function compareTimestamp(value: string, at: number): number {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return NaN;
  const [, y, m, d, h, min, s, fraction, zone] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > days[month - 1]! ||
    Number(h) > 23 ||
    Number(min) > 59 ||
    Number(s) > 59 ||
    (zone !== 'Z' && (Number(zone!.slice(1, 3)) > 23 || Number(zone!.slice(4, 6)) > 59))
  )
    return NaN;
  const milliseconds = Date.parse(value);
  if (milliseconds !== at) return milliseconds - at;
  // Date.parse truncates beyond milliseconds; any remaining nonzero digit is later.
  return /[1-9]/.test(fraction?.slice(3) ?? '') ? 1 : 0;
}

/** Passive projection at an explicit instant; invalid dates and values are omitted. */
export function noPaymentGrants(
  grants: readonly DisplayGrant[],
  asOf: Date,
): readonly DisplayGrant[] {
  const at = asOf.getTime();
  if (!Number.isFinite(at)) return [];
  return grants.filter((grant) => {
    const from = compareTimestamp(grant.effectiveFrom, at);
    const to = grant.effectiveTo === null ? Infinity : compareTimestamp(grant.effectiveTo, at);
    return (
      grant.key.length > 0 &&
      Number.isFinite(grant.value) &&
      grant.value >= 0 &&
      Number.isFinite(from) &&
      !Number.isNaN(to) &&
      from <= 0 &&
      0 < to
    );
  });
}

/** Display active entitlements without making an admission decision. */
export function NoPaymentGrants({
  grants,
  asOf,
}: {
  readonly grants: readonly DisplayGrant[];
  readonly asOf: Date;
}): ReactElement {
  const active = noPaymentGrants(grants, asOf);
  const heading = 'Active entitlements';
  return (
    <section aria-label={heading}>
      <h2>{heading}</h2>
      <p>These values are informational and do not by themselves grant review access.</p>
      {active.length === 0 ? (
        <p>No active entitlements to display.</p>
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
