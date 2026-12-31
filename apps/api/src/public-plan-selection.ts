/** Trusted catalog row shape from packages/db/migrations/0004_billing_schema.sql. */
export interface PlanRow {
  id: string;
  code: string;
  name: string;
  tier: string;
  monthly_price_cents: number;
  annual_price_cents: number | null;
  currency: string;
  is_public: boolean;
}

export type PlanInterval = 'monthly' | 'annual';

/** This mapping is supplied by server composition and must never come from a request. */
export interface PlanPriceMapping {
  planCode: string;
  interval: PlanInterval;
  hostedPriceRef: string;
}

export interface PublicPlanChoice {
  code: string;
  name: string;
  tier: string;
  interval: PlanInterval;
  amountMinor: number;
  currency: string;
}

export interface ResolvedPublicPlanChoice {
  choice: PublicPlanChoice;
  hostedPriceRef: string;
}

const CODE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const CURRENCY = /^[A-Z]{3}$/;
const INTERVALS: readonly PlanInterval[] = ['monthly', 'annual'];
const fail = (): never => {
  throw new Error('Invalid public plan selection');
};

function snapshot<T>(rows: T[]): T[] {
  if (!Array.isArray(rows)) return fail();
  const result: T[] = [];
  for (let index = 0; index < rows.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(rows, index)) return fail();
    result.push(rows[index]!);
  }
  return result;
}

function validAmount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function catalogSnapshot(rows: PlanRow[]): PlanRow[] {
  const result = snapshot(rows).map((row) => {
    if (
      !row ||
      typeof row.id !== 'string' ||
      !row.id ||
      typeof row.code !== 'string' ||
      !CODE.test(row.code) ||
      typeof row.name !== 'string' ||
      row.name.length === 0 ||
      typeof row.tier !== 'string' ||
      row.tier.length === 0 ||
      typeof row.is_public !== 'boolean'
    )
      return fail();
    return { ...row };
  });
  if (new Set(result.map((row) => row.code)).size !== result.length) return fail();
  return result;
}

function mappingSnapshot(rows: PlanPriceMapping[], plans: PlanRow[]): Map<string, string> {
  const planCodes = new Set(plans.map((plan) => plan.code));
  const byChoice = new Map<string, string>();
  for (const mapping of snapshot(rows)) {
    if (
      !mapping ||
      typeof mapping.planCode !== 'string' ||
      !planCodes.has(mapping.planCode) ||
      !INTERVALS.includes(mapping.interval) ||
      typeof mapping.hostedPriceRef !== 'string' ||
      mapping.hostedPriceRef.length === 0
    )
      return fail();
    const key = `${mapping.planCode}:${mapping.interval}`;
    if (byChoice.has(key)) return fail();
    byChoice.set(key, mapping.hostedPriceRef);
  }
  return byChoice;
}

function choiceFor(plan: PlanRow, interval: PlanInterval): PublicPlanChoice {
  if (
    !CURRENCY.test(plan.currency) ||
    !validAmount(plan.monthly_price_cents) ||
    !validAmount(plan.annual_price_cents)
  )
    return fail();
  return {
    code: plan.code,
    name: plan.name,
    tier: plan.tier,
    interval,
    amountMinor: interval === 'monthly' ? plan.monthly_price_cents : plan.annual_price_cents,
    currency: plan.currency,
  };
}

function currentChoices(plans: PlanRow[], mappings: PlanPriceMapping[]) {
  const catalog = catalogSnapshot(plans);
  const hosted = mappingSnapshot(mappings, catalog);
  const choices: { choice: PublicPlanChoice; hostedPriceRef: string }[] = [];
  for (const plan of catalog) {
    if (!plan.is_public) continue;
    for (const interval of INTERVALS) {
      const hostedPriceRef = hosted.get(`${plan.code}:${interval}`);
      if (!hostedPriceRef) return fail();
      choices.push({ choice: choiceFor(plan, interval), hostedPriceRef });
    }
  }
  choices.sort(
    (left, right) =>
      left.choice.code.localeCompare(right.choice.code) ||
      INTERVALS.indexOf(left.choice.interval) - INTERVALS.indexOf(right.choice.interval),
  );
  return choices;
}

/** Returns a detached, stable projection with no processor references. */
export function listPublicPlanChoices(
  plans: PlanRow[],
  mappings: PlanPriceMapping[],
): PublicPlanChoice[] {
  return currentChoices(plans, mappings).map(({ choice }) => ({ ...choice }));
}

/** Resolve a displayed code/cadence using current trusted catalog and mapping data. */
export function resolvePublicPlanChoice(
  plans: PlanRow[],
  mappings: PlanPriceMapping[],
  code: string,
  interval: PlanInterval,
): ResolvedPublicPlanChoice {
  if (typeof code !== 'string' || !CODE.test(code) || !INTERVALS.includes(interval)) return fail();
  const match = currentChoices(plans, mappings).find(
    (entry) => entry.choice.code === code && entry.choice.interval === interval,
  );
  if (!match) return fail();
  return { choice: { ...match.choice }, hostedPriceRef: match.hostedPriceRef };
}
