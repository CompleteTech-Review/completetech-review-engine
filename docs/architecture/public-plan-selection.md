# Public plan selection

`apps/api/src/public-plan-selection.ts` is an internal, offline selection seam. Its
inputs are trusted plan rows in the shape of the `plans` table from migration 0004
and a separately supplied server mapping from plan code and interval to a hosted
price reference. The browser receives a detached projection containing code, name,
tier, interval, amount in minor units and currency. Processor references stay in the
server result of `resolvePublicPlanChoice` and are not included in the listing.

The catalog is authoritative for visibility and price. Both listing and resolution
reject duplicate plan codes, duplicate or unknown mappings, missing monthly or
annual mappings, invalid minor units and invalid currency. Annual price must exist
for every public plan. Resolution accepts only a code and cadence, reads current
trusted rows again, and rejects a plan that has become private since it was shown.
Client submitted amounts or processor references are not accepted as selection
inputs.

The checkout composition should call `resolvePublicPlanChoice` with the current
catalog rows, server configured mappings and submitted code and interval. It then
uses the returned `hostedPriceRef` when constructing the hosted checkout request;
the browser submits neither a price nor that reference. This module does not query
the database, seed the catalog, define actual prices, expose a route or contact a
payment processor. Catalog loading, hosted checkout creation and live payment
behavior remain outside this selection function.
