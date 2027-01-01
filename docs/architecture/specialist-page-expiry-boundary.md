# Paginated Specialists expiry boundary

`apps/worker/test/specialist-page-expiry-boundary.test.ts` exercises freshness enforcement at the completion of a paginated read through `evaluateReferencedIssueSpecialistsPages`. Each case uses synthetic page readers, deferred final pages, a single coherent `observedAt` across pages, and controlled fake timers alongside explicit `now` fixtures.

## Verified behaviors

- A read that starts within `maxReadAgeMs` and completes exactly on the boundary (`now - observedAt === maxReadAgeMs`) succeeds and adds mapped specialists from every page.
- A read completing one millisecond beyond the limit (`now - observedAt === maxReadAgeMs + 1`) rejects with `stale Specialists field observation` and returns no partial routing result.
- A fresh retry after an expired read succeeds and adds only the mapped specialists, while empty selections across all pages preserve the mandatory routing floor (`clean-code`, `house-style`).
- An issue that is both referenced and closed by the PR is deduplicated into a single Project item ID across page requests.
- An independent concurrent PR finishing within the freshness bound succeeds without being affected by a slower PR expiring.
- Future `observedAt` timestamps are rejected as stale on both the default clock path and explicit `now` fixtures.
- Default clock (`Date.now()` under fake timers) and explicit `now` fixtures match at exact limit, limit plus one millisecond, and future timestamps.

## Scope and limits

These tests perform no GitHub API reads, Project mutations, or routing policy changes. They verify the offline adapter and freshness contract only; live GitHub Projects readback remains open.
